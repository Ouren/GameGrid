import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { currentOs, gitFs } from '@/storage'
import type { FolderSource } from '@/storage'

let base: string
let root: string
let outside: string
let source: FolderSource

const author = { name: 'Tester', email: 'tester@example.invalid' }

beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-gitfs-'))
  root = path.join(base, 'root')
  outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(root, 'proj', 'scripts'), { recursive: true })
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET')
  fs.writeFileSync(path.join(root, 'proj', 'hero.png'), 'PNG')
  fs.writeFileSync(path.join(root, 'proj', 'scripts', 'player.gd'), 'extends Node')
  // Build the fixture repo with plain fs (test code may); the code under test only reads it.
  const dir = path.join(root, 'proj')
  await git.init({ fs, dir, defaultBranch: 'main' })
  await git.add({ fs, dir, filepath: 'hero.png' })
  await git.commit({ fs, dir, message: 'first GG-1', author })
  await git.branch({ fs, dir, ref: 'feature' })
  source = { id: 'g', name: 'g', caseSensitive: 'auto', mappings: { [currentOs()]: root } }
})

afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

describe('gitFs', () => {
  it('lets isomorphic-git read branches and the log, including the ignored .git folder', async () => {
    const g = gitFs(source)
    const dir = g.dirFor('proj' as never)
    expect((await git.listBranches({ fs: g.fs, dir })).sort()).toEqual(['feature', 'main'])
    const log = await git.log({ fs: g.fs, dir })
    expect(log).toHaveLength(1)
    expect(log[0].commit.message).toContain('GG-1')
    expect(await git.resolveRef({ fs: g.fs, dir, ref: 'HEAD' })).toBe(log[0].oid)
  })

  it('dirFor maps a root-relative folder to an absolute path and refuses escapes', () => {
    const g = gitFs(source)
    expect(g.dirFor('')).toBe(path.resolve(root))
    expect(() => g.dirFor('../outside' as never)).toThrow()
    expect(() => g.dirFor('/abs' as never)).toThrow()
  })

  it('refuses every write', async () => {
    const g = gitFs(source)
    const p = path.join(root, 'proj', 'new.txt')
    const writes: [string, () => Promise<unknown>][] = [
      ['writeFile', () => g.fs.promises.writeFile(p, 'x')],
      ['unlink', () => g.fs.promises.unlink(path.join(root, 'proj', 'hero.png'))],
      ['mkdir', () => g.fs.promises.mkdir(path.join(root, 'proj', 'd'))],
      ['rmdir', () => g.fs.promises.rmdir(path.join(root, 'proj'))],
      ['rm', () => g.fs.promises.rm(path.join(root, 'proj'))],
      ['symlink', () => g.fs.promises.symlink('a', 'b')],
      ['chmod', () => g.fs.promises.chmod(p, 0o777)],
    ]
    for (const [name, call] of writes) await expect(call(), name).rejects.toMatchObject({ code: 'EROFS' })
    expect(fs.existsSync(p)).toBe(false)
    expect(fs.existsSync(path.join(root, 'proj', 'hero.png'))).toBe(true)
    // isomorphic-git's own writers fail too
    await expect(git.commit({ fs: g.fs, dir: g.dirFor('proj' as never), message: 'x', author })).rejects.toBeTruthy()
  })

  it('refuses paths outside the root, however they are spelled', async () => {
    const g = gitFs(source)
    for (const p of [
      path.join(outside, 'secret.txt'),
      path.join(root, '..', 'outside', 'secret.txt'),
      path.join(root, 'proj', '..', '..', 'outside', 'secret.txt'),
    ]) {
      await expect(g.fs.promises.readFile(p), p).rejects.toMatchObject({ code: 'EACCES' })
      await expect(g.fs.promises.stat(p), p).rejects.toMatchObject({ code: 'EACCES' })
      await expect(g.fs.promises.readdir(path.dirname(p)), p).rejects.toMatchObject({ code: 'EACCES' })
    }
    await expect(g.fs.promises.readFile('\u0000')).rejects.toBeTruthy()
  })

  it('does not follow a link that leads out of the root', async () => {
    const link = path.join(root, 'proj', 'escape')
    try {
      fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return // links not available here
    }
    const g = gitFs(source)
    await expect(g.fs.promises.readdir(link)).rejects.toMatchObject({ code: 'EACCES' })
    await expect(g.fs.promises.readFile(path.join(link, 'secret.txt'))).rejects.toMatchObject({ code: 'EACCES' })
    fs.rmSync(link, { recursive: true, force: true })
  })

  it('never reads code files', async () => {
    const g = gitFs(source)
    await expect(g.fs.promises.readFile(path.join(root, 'proj', 'scripts', 'player.gd'))).rejects.toMatchObject({ code: 'EACCES' })
    expect(Buffer.from((await g.fs.promises.readFile(path.join(root, 'proj', 'hero.png'))) as Uint8Array).toString()).toBe('PNG')
  })

  it('exposes the root as dir', () => {
    expect(gitFs(source).dir).toBe(path.resolve(root))
  })

  describe('linked worktrees', () => {
    const mainRepo = () => path.join(base, 'main-repo')
    const wt = () => path.join(root, 'wt')
    const wtGit = () => path.join(mainRepo(), '.git', 'worktrees', 'wt')

    beforeAll(() => {
      fs.mkdirSync(wtGit(), { recursive: true })
      fs.writeFileSync(path.join(mainRepo(), '.git', 'HEAD'), 'ref: refs/heads/main\n')
      fs.writeFileSync(path.join(wtGit(), 'HEAD'), 'ref: refs/heads/feature\n')
      fs.writeFileSync(path.join(wtGit(), 'commondir'), '../..\n')
      fs.mkdirSync(wt())
      fs.writeFileSync(path.join(wt(), '.git'), `gitdir: ${wtGit()}\n`)
      fs.writeFileSync(path.join(wtGit(), 'gitdir'), path.join(wt(), '.git') + '\n')
    })

    it('outside folders stay unreadable until the pointer is validated and linked', async () => {
      const g = gitFs(source)
      await expect(g.fs.promises.readFile(path.join(wtGit(), 'HEAD'))).rejects.toMatchObject({ code: 'EACCES' })
      const linked = await g.linkWorktree('wt' as never)
      expect(linked).toEqual({ ok: true, gitdir: wtGit(), commondir: path.join(mainRepo(), '.git'), repoKey: expect.stringMatching(/^[0-9a-f]{64}$/) })
      expect(String(await g.fs.promises.readFile(path.join(wtGit(), 'HEAD'), 'utf8')).trim()).toBe('ref: refs/heads/feature')
      expect(String(await g.fs.promises.readFile(path.join(mainRepo(), '.git', 'HEAD'), 'utf8')).trim()).toBe('ref: refs/heads/main')
      // still read-only, still nothing else outside
      await expect(g.fs.promises.writeFile(path.join(wtGit(), 'HEAD'), 'x')).rejects.toMatchObject({ code: 'EROFS' })
      await expect(g.fs.promises.readFile(path.join(outside, 'secret.txt'))).rejects.toMatchObject({ code: 'EACCES' })
      await expect(g.fs.promises.readdir(base)).rejects.toMatchObject({ code: 'EACCES' })
    })

    it('a pointer that is not a real worktree gitdir grants nothing', async () => {
      const g = gitFs(source)
      const bad = path.join(root, 'bad')
      fs.mkdirSync(bad)
      for (const target of [outside, path.join(base, 'does-not-exist', '.git', 'worktrees', 'x'), path.parse(base).root, '../../outside']) {
        fs.writeFileSync(path.join(bad, '.git'), `gitdir: ${target}\n`)
        // Only the target that names a worktree folder is refused; the rest are not worktrees at all.
        expect(await g.linkWorktree('bad' as never), target).toEqual(target.includes('worktrees') ? { ok: false, refused: 'missing' } : null)
      }
      fs.writeFileSync(path.join(bad, '.git'), 'not a pointer\n')
      expect(await g.linkWorktree('bad' as never)).toBeNull()
      expect(await g.linkWorktree('proj' as never)).toBeNull() // a normal repo: .git is a folder
      await expect(g.fs.promises.readFile(path.join(outside, 'secret.txt'))).rejects.toMatchObject({ code: 'EACCES' })
    })
  })

  it('reports ENOENT for missing files, which isomorphic-git relies on', async () => {
    const g = gitFs(source)
    await expect(g.fs.promises.readFile(path.join(root, 'proj', 'nope.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(g.fs.promises.stat(path.join(root, 'proj', 'no', 'such', 'dir'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
