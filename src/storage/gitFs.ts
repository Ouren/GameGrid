/**
 * A narrow, read-only `fs` for isomorphic-git (step 8). Lives in src/storage so the rest of the
 * app never imports node:fs. Differences from the normal adapter, on purpose:
 *  - `.git` is reachable here (the indexer ignores it, so FileAccess never serves it);
 *  - there are no writes at all: every mutating call fails with EROFS;
 *  - code files are never read, even from a working tree;
 *  - every path must stay inside the folder source's root, links included. A linked-worktree
 *    `.git` file whose `gitdir:` points outside the root is therefore refused.
 *
 * isomorphic-git is handed absolute paths, so `dirFor` returns one. Those strings are for
 * isomorphic-git only: never store them, log them or send them to a client.
 */
import fs from 'node:fs'
import path from 'node:path'

import { isCodeFile } from '../lib/codeFiles'
import { assertRelPath, currentOs, rootFor, toAbs } from './paths'
import type { FolderSource, RelPath } from './types'

type Fail = Error & { code: string }
const fail = (code: string, message: string): Fail => Object.assign(new Error(message), { code })

export interface GitFsPromises {
  readFile(p: string, opts?: unknown): Promise<Uint8Array | string>
  readdir(p: string, opts?: unknown): Promise<string[]>
  stat(p: string): Promise<fs.Stats>
  lstat(p: string): Promise<fs.Stats>
  readlink(p: string): Promise<string>
  writeFile(p: string, ...rest: unknown[]): Promise<never>
  unlink(p: string): Promise<never>
  mkdir(p: string, ...rest: unknown[]): Promise<never>
  rmdir(p: string): Promise<never>
  rm(p: string, ...rest: unknown[]): Promise<never>
  symlink(...args: unknown[]): Promise<never>
  chmod(...args: unknown[]): Promise<never>
}

export interface GitFs {
  /** Pass as isomorphic-git's `fs`. */
  fs: { promises: GitFsPromises }
  /** The source's root on this OS: isomorphic-git's `dir` for a repo at the root. */
  dir: string
  /** Absolute directory for a folder under the root ('' is the root): isomorphic-git's `dir`. */
  dirFor(rel: RelPath | ''): string
  /**
   * For a linked worktree: `<rel>/.git` is a file saying `gitdir: <path>`. If that path really is a
   * `<repo>/.git/worktrees/<name>` folder, this allows read-only access to it and to the main
   * `.git` it belongs to (they may sit outside the root), and returns the gitdir to pass to
   * isomorphic-git. Anything else (a pointer to /etc, a missing target) returns null and grants nothing.
   */
  linkWorktree(rel: RelPath | ''): Promise<{ gitdir: string } | null>
}

export function gitFs(source: FolderSource): GitFs {
  const root = rootFor(source, currentOs())
  let realRootP: Promise<string> | undefined
  const realRoot = () => (realRootP ??= fs.promises.realpath(/* turbopackIgnore: true */ root))

  const inside = (base: string, target: string) => {
    const r = path.relative(/* turbopackIgnore: true */ base, target)
    return r === '' || !(r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r))
  }

  /** Extra read-only roots granted by linkWorktree: validated worktree gitdirs and their main .git. */
  const extraRoots: { abs: string; real: string }[] = []
  const inExtra = (abs: string) => extraRoots.some((x) => inside(x.abs, abs))

  /** Lexical check, then (if it exists) a check of where it really points. Returns the absolute path to use. */
  async function allow(p: string, opts: { link?: boolean } = {}): Promise<string> {
    if (typeof p !== 'string' || p.includes('\u0000')) throw fail('EINVAL', 'invalid path')
    const abs = path.resolve(/* turbopackIgnore: true */ p)
    const extra = !inside(root, abs) && inExtra(abs)
    if (!extra && !inside(root, abs)) throw fail('EACCES', 'outside the folder source')
    const rr = await realRoot()
    // For a link itself (lstat/readlink) only its folder must resolve inside; otherwise the target must.
    const probe = opts.link ? path.dirname(/* turbopackIgnore: true */ abs) : abs
    let real: string | undefined
    try {
      real = await fs.promises.realpath(/* turbopackIgnore: true */ probe)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e
      // Missing: let the real call report ENOENT, which isomorphic-git expects when probing.
    }
    if (real !== undefined && !inside(rr, real) && !extraRoots.some((x) => inside(x.real, real))) {
      throw fail('EACCES', 'outside the folder source')
    }
    return abs
  }

  const refuseWrite = (what: string) => async (): Promise<never> => {
    throw fail('EROFS', `read-only: ${what}`)
  }

  const promises: GitFsPromises = {
    async readFile(p, opts) {
      const abs = await allow(p)
      if (isCodeFile(path.basename(/* turbopackIgnore: true */ abs))) throw fail('EACCES', 'code files are never read')
      // A named pipe or device would hold the read for ever (its size reads as 0). A folder is left
      // to readFile, whose own error isomorphic-git expects.
      const kind = await fs.promises.stat(/* turbopackIgnore: true */ abs)
      if (!kind.isFile() && !kind.isDirectory()) throw fail('EACCES', 'not a regular file')
      return fs.promises.readFile(/* turbopackIgnore: true */ abs, opts as never)
    },
    async readdir(p, opts) {
      return fs.promises.readdir(/* turbopackIgnore: true */ await allow(p), opts as never) as Promise<string[]>
    },
    async stat(p) {
      return fs.promises.stat(/* turbopackIgnore: true */ await allow(p))
    },
    async lstat(p) {
      return fs.promises.lstat(/* turbopackIgnore: true */ await allow(p, { link: true }))
    },
    async readlink(p) {
      return fs.promises.readlink(/* turbopackIgnore: true */ await allow(p, { link: true }))
    },
    writeFile: refuseWrite('writeFile'),
    unlink: refuseWrite('unlink'),
    mkdir: refuseWrite('mkdir'),
    rmdir: refuseWrite('rmdir'),
    rm: refuseWrite('rm'),
    symlink: refuseWrite('symlink'),
    chmod: refuseWrite('chmod'),
  }

  const dirFor = (rel: RelPath | '') => toAbs(source, assertRelPath(rel))

  /** Reads a small text file that must be inside the root or an already granted extra root. */
  const readSmall = async (p: string): Promise<string | null> => {
    try {
      const s = await fs.promises.stat(/* turbopackIgnore: true */ await allow(p))
      if (!s.isFile() || s.size > 4096) return null
      return String(await promises.readFile(p, 'utf8')).trim()
    } catch {
      return null
    }
  }
  const isDir = async (p: string) => {
    try {
      return (await fs.promises.stat(/* turbopackIgnore: true */ p)).isDirectory()
    } catch {
      return false
    }
  }

  return {
    fs: { promises },
    dir: root,
    dirFor,
    async linkWorktree(rel) {
      const worktree = dirFor(rel)
      const pointer = await readSmall(path.join(/* turbopackIgnore: true */ worktree, '.git'))
      const m = pointer ? /^gitdir:\s*(.+)$/.exec(pointer) : null
      if (!m) return null
      const gitdir = path.resolve(/* turbopackIgnore: true */ worktree, m[1].trim())
      // Must look like <repo>/.git/worktrees/<name>: the shape `git worktree add` makes.
      const parent = path.dirname(/* turbopackIgnore: true */ gitdir)
      if (path.basename(/* turbopackIgnore: true */ parent) !== 'worktrees' || path.basename(path.dirname(parent)) !== '.git') return null
      if (!(await isDir(gitdir))) return null
      const mainGit = path.dirname(/* turbopackIgnore: true */ parent)
      if (!(await isDir(mainGit))) return null
      for (const abs of [gitdir, mainGit]) {
        if (!extraRoots.some((x) => x.abs === abs)) extraRoots.push({ abs, real: await fs.promises.realpath(/* turbopackIgnore: true */ abs) })
      }
      return { gitdir }
    },
  }
}
