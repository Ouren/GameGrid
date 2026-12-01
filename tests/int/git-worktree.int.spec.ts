/**
 * A linked worktree whose git data sits outside the added folder (1.1). It is read only when the
 * `.git` file names a `<repo>/.git/worktrees/<name>` folder on this computer that names the same
 * `.git` file back. Anything else is listed with the reason and nothing behind it is read.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import git from 'isomorphic-git'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { closeGitWorker, detectRepos, gitHandle, syncSource } from '@/git'
import { toStorageSource } from '@/model/folderSources'
import { currentOs, gitFs } from '@/storage'
import type { FolderSource } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gg-worktree-')))
const workers = path.join(root, 'workers')
const previous = process.env.GG_WORKER_DIR
const author = { name: 'Test Author', email: 'author@example.invalid' }

let payload: Payload
let close: () => Promise<void>
let nextSource = 200

beforeAll(async () => {
  await build({
    entryPoints: [path.join(process.cwd(), 'src', 'jobs', 'workers', 'git.worker.ts')],
    outfile: path.join(workers, 'git.worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'warning',
  })
  const booted = await bootPayload()
  payload = booted.payload
  close = booted.close
}, 120_000)

afterAll(async () => {
  await closeGitWorker()
  if (previous === undefined) delete process.env.GG_WORKER_DIR
  else process.env.GG_WORKER_DIR = previous
  await close?.()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const sourceFor = (dir: string): FolderSource => toStorageSource({ id: 1, name: 'x', mappings: { [currentOs()]: dir }, caseSensitive: 'auto' } as never)

function snapshot(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[]).sort().map((rel) => {
    const st = fs.statSync(path.join(dir, rel))
    return st.isFile() ? `${rel} ${st.size} ${st.mtimeMs} ${createHash('sha1').update(fs.readFileSync(path.join(dir, rel))).digest('hex')}` : rel
  })
}

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const slashes = (p: string) => p.split(path.sep).join('/')

/** A repository outside the added folder, and a worktree of it inside, laid out as `git worktree add` does. */
async function pair(name: string, message = 'worktree commit') {
  const base = path.join(root, name)
  const main = path.join(base, 'main')
  const added = path.join(base, 'added')
  const wt = path.join(added, 'wt')
  const admin = path.join(main, '.git', 'worktrees', 'wt')
  fs.mkdirSync(wt, { recursive: true })
  await git.init({ fs, dir: main, defaultBranch: 'main' })
  write(path.join(main, 'hero.png'), 'PNG')
  await git.add({ fs, dir: main, filepath: 'hero.png' })
  const oid = await git.commit({ fs, dir: main, message, author })
  await git.branch({ fs, dir: main, ref: 'feature', object: oid })
  write(path.join(admin, 'HEAD'), 'ref: refs/heads/feature\n')
  write(path.join(admin, 'commondir'), '../..\n')
  write(path.join(admin, 'gitdir'), slashes(path.join(wt, '.git')) + '\n')
  write(path.join(wt, '.git'), `gitdir: ${slashes(admin)}\n`)
  return { base, main, added, wt, admin, oid, pointAt: (target: string) => write(path.join(wt, '.git'), `gitdir: ${target}\n`) }
}

async function sync(dir: string, worker: boolean) {
  const sourceId = String(nextSource++)
  if (worker) process.env.GG_WORKER_DIR = workers
  else delete process.env.GG_WORKER_DIR
  try {
    const results = await syncSource(payload, gitHandle(sourceFor(dir)), sourceId)
    const repos = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } }, depth: 0 })).docs as unknown as Record<string, any>[]
    const commits = repos.length
      ? ((await payload.find({ collection: 'git-commits', where: { repo: { in: repos.map((r) => r.id) } }, depth: 0 })).docs as unknown as Record<string, any>[])
      : []
    return { results, repos, commits }
  } finally {
    delete process.env.GG_WORKER_DIR
  }
}

describe.each([
  ['in the server (dev)', false],
  ['in the reader process', true],
])('a worktree of a repository outside the added folder, read %s', (_how, worker) => {
  const tag = worker ? 'w' : 's'

  it('is found and its history is read, without writing anything', async () => {
    const p = await pair(`good-${tag}`)
    const before = snapshot(p.base)
    const { results, repos, commits } = await sync(p.added, worker)
    expect(results).toMatchObject([{ rootRelPath: 'wt', scanned: true }])
    expect(repos[0]).toMatchObject({ defaultBranch: 'feature', headOid: p.oid })
    expect(repos[0].scanFailure ?? null).toBeNull()
    expect(commits.map((c) => c.oid)).toEqual([p.oid])
    expect(commits[0].changedPaths).toEqual(['hero.png'])
    expect(snapshot(p.base)).toEqual(before)
  }, 60_000)
})

/** Nothing of the target may be stored, and the repo is listed with the reason. */
async function expectRefused(added: string, reason: string) {
  const { results, repos, commits } = await sync(added, true)
  expect(results).toMatchObject([{ rootRelPath: 'wt', scanned: false, error: 'link-refused' }])
  expect(repos).toHaveLength(1)
  expect(repos[0]).toMatchObject({ scanFailure: { reason: 'link-refused', link: reason }, branches: [], tags: [] })
  expect(repos[0].headOid ?? null).toBeNull()
  expect(repos[0].defaultBranch ?? null).toBeNull()
  expect(repos[0].originSuggestion ?? null).toBeNull()
  expect(commits).toEqual([])
}

describe('a link that is not this folder’s own worktree', () => {
  it('a .git file naming another repository', async () => {
    const mine = await pair('forge-repo')
    const victim = await pair('victim-repo', 'SECRET')
    mine.pointAt(path.join(victim.main, '.git'))
    await expectRefused(mine.added, 'shape')
  })

  it('a .git file naming another repository’s real worktree', async () => {
    const mine = await pair('forge-wt')
    const victim = await pair('victim-wt', 'SECRET')
    mine.pointAt(victim.admin)
    await expectRefused(mine.added, 'back-pointer')
  })

  it('a worktree folder with no pointer back', async () => {
    const p = await pair('no-back')
    fs.rmSync(path.join(p.admin, 'gitdir'))
    await expectRefused(p.added, 'back-pointer')
  })

  it('a common folder that is not the repository the worktree sits in', async () => {
    const p = await pair('bad-common')
    const victim = await pair('victim-common', 'SECRET')
    write(path.join(p.admin, 'commondir'), slashes(path.join(victim.main, '.git')) + '\n')
    await expectRefused(p.added, 'commondir')
  })

  it('a target that is gone', async () => {
    const p = await pair('gone')
    fs.rmSync(p.main, { recursive: true, force: true })
    await expectRefused(p.added, 'missing')
  })

  it.runIf(process.platform === 'win32')('a worktree folder that is a junction to a folder of another name', async () => {
    const p = await pair('junction')
    const elsewhere = path.join(p.base, 'plain')
    fs.renameSync(p.admin, elsewhere)
    fs.symlinkSync(elsewhere, p.admin, 'junction')
    await expectRefused(p.added, 'shape')
  })

  it('accepts a relative pointer back, as newer git can write', async () => {
    const p = await pair('relative')
    write(path.join(p.admin, 'gitdir'), slashes(path.relative(p.admin, path.join(p.wt, '.git'))) + '\n')
    const { commits } = await sync(p.added, false)
    expect(commits.map((c) => c.oid)).toEqual([p.oid])
  })

  it('a repository read before whose link is no longer right loses its refs, and a repair is read again', async () => {
    const p = await pair('turned')
    const sourceId = '900'
    const h = () => gitHandle(sourceFor(p.added))
    await syncSource(payload, h(), sourceId)
    fs.rmSync(path.join(p.admin, 'gitdir'))
    const [r] = await syncSource(payload, h(), sourceId)
    expect(r).toMatchObject({ error: 'link-refused' })
    const row = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0] as unknown as Record<string, any>
    expect(row).toMatchObject({ branches: [], tags: [] })
    expect(row.refsHash ?? null).toBeNull()
    write(path.join(p.admin, 'gitdir'), slashes(path.join(p.wt, '.git')) + '\n')
    const [again] = await syncSource(payload, h(), sourceId)
    expect(again).toMatchObject({ scanned: true })
  })

  it('does not hide repositories further down', async () => {
    const p = await pair('nested')
    p.pointAt(slashes(path.join(root, 'nowhere', '.git', 'worktrees', 'x')))
    await git.init({ fs, dir: path.join(p.wt, 'inner'), defaultBranch: 'main' })
    expect((await detectRepos(gitHandle(sourceFor(p.added)))).map((l) => l.rootRelPath).sort()).toEqual(['wt', 'wt/inner'])
  })

  it('one worktree’s access is not lent to another folder', async () => {
    const p = await pair('lend')
    // A second folder naming the main repository's .git, which the good worktree may read.
    write(path.join(p.added, 'zz', '.git'), `gitdir: ${slashes(path.join(p.main, '.git'))}\n`)
    const handle = gitHandle(sourceFor(p.added))
    const locs = await detectRepos(handle)
    expect(locs.find((l) => l.rootRelPath === 'zz')).toMatchObject({ linkRefused: 'shape', gitdir: '' })
    const fsp = (handle.fs as ReturnType<typeof gitFs>['fs']).promises
    await expect(fsp.readFile(path.join(p.main, '.git', 'HEAD'))).rejects.toMatchObject({ code: 'EACCES' })
  })
})

describe('a link inside a folder that may be read', () => {
  // A junction needs no special rights on Windows; elsewhere this is a plain directory link. A link
  // to a network share takes the same path through the check, but needs rights to create.
  it.each(['the added folder', 'a linked repository'])('is not followed when it leads out, from %s', async (where) => {
    const p = await pair(`inner-link-${where.length}`)
    const outside = path.join(p.base, 'elsewhere')
    write(path.join(outside, 'aim', 'HEAD'), 'ref: refs/heads/x\n')
    const handle = gitHandle(sourceFor(p.added))
    const g = gitFs(sourceFor(p.added))
    let from = path.join(p.added, 'jump')
    let fsp = (handle.fs as ReturnType<typeof gitFs>['fs']).promises
    if (where === 'a linked repository') {
      expect(await g.linkWorktree('wt' as never)).toMatchObject({ ok: true })
      fsp = g.fs.promises
      from = path.join(p.main, '.git', 'jump')
    }
    fs.symlinkSync(outside, from, process.platform === 'win32' ? 'junction' : 'dir')
    const followed = vi.spyOn(fs.promises, 'realpath')
    const statted = vi.spyOn(fs.promises, 'stat')
    try {
      const through = path.join(from, 'aim', 'HEAD')
      for (const call of [() => fsp.readFile(through), () => fsp.stat(through), () => fsp.lstat(through), () => fsp.readdir(from)]) {
        await expect(call()).rejects.toMatchObject({ code: 'EACCES' })
      }
      expect([...followed.mock.calls, ...statted.mock.calls].map((c) => String(c[0])).filter((x) => x.includes('jump'))).toEqual([])
    } finally {
      followed.mockRestore()
      statted.mockRestore()
    }
  })

  it('is followed when it stays inside', async () => {
    const p = await pair('inner-ok')
    write(path.join(p.added, 'real', 'file.bin'), 'x')
    fs.symlinkSync(path.join(p.added, 'real'), path.join(p.added, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    const fsp = gitFs(sourceFor(p.added)).fs.promises
    expect(String(await fsp.readFile(path.join(p.added, 'alias', 'file.bin'), 'utf8'))).toBe('x')
  })
})

describe('what an earlier read stored', () => {
  it('is kept while the repository is only unreachable', async () => {
    const p = await pair('unplugged')
    const sourceId = '902'
    const h = () => gitHandle(sourceFor(p.added))
    await syncSource(payload, h(), sourceId)
    fs.renameSync(p.main, p.main + '-away')
    const [r] = await syncSource(payload, h(), sourceId)
    expect(r).toMatchObject({ error: 'link-refused' })
    const row = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0]
    expect((await payload.find({ collection: 'git-commits', where: { repo: { equals: row.id } } })).totalDocs).toBe(1)
  })

  it('its commits are removed when the link is refused', async () => {
    const p = await pair('commits-go')
    const sourceId = '901'
    const h = () => gitHandle(sourceFor(p.added))
    await syncSource(payload, h(), sourceId)
    const id = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0].id
    const count = async () => (await payload.find({ collection: 'git-commits', where: { repo: { equals: id } } })).totalDocs
    expect(await count()).toBe(1)
    await payload.update({ collection: 'git-repos', id, data: { githubEtag: 'e', githubLastSha: p.oid } as never })
    fs.rmSync(path.join(p.admin, 'gitdir'))
    await syncSource(payload, h(), sourceId)
    expect(await count()).toBe(0)
    const after = (await payload.findByID({ collection: 'git-repos', id })) as unknown as Record<string, unknown>
    expect([after.githubEtag ?? null, after.githubLastSha ?? null]).toEqual([null, null])
  })
})

describe('where a pointer is judged to lead', () => {
  it('only its resolved place decides: a network spelling inside a network root stays inside', async () => {
    const { leavesRoot } = await import('@/git/repo')
    const root = String.raw`\\nas\proj`
    expect(leavesRoot(path.win32, root, path.win32.resolve(root, 'repo-wt', '//nas/proj/repo/.git/worktrees/repo-wt'))).toBe(false)
    expect(leavesRoot(path.win32, root, path.win32.resolve(root, '//other/share/.git/worktrees/x'))).toBe(true)
    const local = String.raw`C:\proj`
    expect(leavesRoot(path.win32, local, path.win32.resolve(local, String.raw`\\?\C:\proj\x`))).toBe(true)
    expect(leavesRoot(path.win32, local, String.raw`C:\proj\..data`)).toBe(false)
  })
})

describe('a network or device path', () => {
  const NETWORK = [
    '\\\\attacker.invalid\\share\\r\\.git\\worktrees\\x',
    '//attacker.invalid/share/r/.git/worktrees/x',
    '\\\\?\\UNC\\attacker.invalid\\share\\r\\.git\\worktrees\\x',
    '\\\\?\\C:\\r\\.git\\worktrees\\x',
    '\\\\.\\pipe\\r\\.git\\worktrees\\x',
    '\\??\\UNC\\attacker.invalid\\share\\r\\.git\\worktrees\\x',
  ]

  /** Every path the server's fs was given while `work` ran. */
  async function touched(work: () => Promise<unknown>): Promise<string[]> {
    const spies = (['stat', 'lstat', 'realpath', 'readFile', 'readdir', 'readlink', 'open'] as const).map((m) => vi.spyOn(fs.promises, m))
    try {
      await work()
      return spies.flatMap((s) => s.mock.calls.map((c) => String(c[0])))
    } finally {
      for (const s of spies) s.mockRestore()
    }
  }

  it.each(NETWORK)('in the .git file is refused before anything touches it: %s', async (target) => {
    const p = await pair(`unc-${createHash('sha1').update(target).digest('hex').slice(0, 8)}`)
    p.pointAt(target)
    const paths = await touched(() => expectRefused(p.added, 'not-local'))
    expect(paths.filter((x) => /attacker|pipe|worktrees[\\/]x/.test(x))).toEqual([])
  })

  it.each(['gitdir', 'commondir'])('in the worktree’s %s file is refused the same way', async (file) => {
    const p = await pair(`unc-${file}`)
    write(path.join(p.admin, file), '\\\\attacker.invalid\\share\\x\n')
    const paths = await touched(() => expectRefused(p.added, 'not-local'))
    expect(paths.filter((x) => x.includes('attacker'))).toEqual([])
  })
})
