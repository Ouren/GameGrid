/**
 * A narrow, read-only `fs` for isomorphic-git (step 8). Lives in src/storage so the rest of the
 * app never imports node:fs. Differences from the normal adapter, on purpose:
 *  - `.git` is reachable here (the indexer ignores it, so FileAccess never serves it);
 *  - there are no writes at all: every mutating call fails with EROFS;
 *  - code files are never read, even from a working tree;
 *  - every path must stay inside the folder source's root, links included. The one way out is
 *    linkWorktree(), for a linked worktree whose repository is outside the root.
 *
 * isomorphic-git is handed absolute paths, so `dirFor` returns one. Those strings are for
 * isomorphic-git only: never store them, log them or send them to a client.
 */
import fs from 'node:fs'
import path from 'node:path'

import { isCodeFile } from '../lib/codeFiles'
import { assertRelPath, currentOs, rootFor, toAbs } from './paths'
import type { FolderSource, RelPath, WorktreeLink, WorktreeRefusal } from './types'

type Fail = Error & { code: string }
const fail = (code: string, message: string): Fail => Object.assign(new Error(message), { code })

/** .git, gitdir and commondir files are one short line. */
const MAX_POINTER_BYTES = 4096
const MAX_LINK_HOPS = 40

/**
 * Whether a path as written stays off the network, judged from the text alone, because merely
 * looking at a network share can send this user's Windows login to that server. Refuses UNC paths
 * and the device forms that start with two slashes or with \??\.
 */
const localSpelling = (p: string): boolean => !/^[\\/]{2}/.test(p) && !/^[\\/]\?\?[\\/]/.test(p) && !p.includes('\u0000')

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** A link's target as text. Windows may spell a local one with the long-path prefix, which is dropped. */
const linkText = (to: string): string => to.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')

class Refused extends Error {
  constructor(readonly reason: WorktreeRefusal) {
    super(reason)
  }
}

/**
 * Where an absolute path really leads, found one part at a time, so a link on the way that leads to
 * the network is refused before anything follows it. On Windows a mapped network drive is refused
 * too: the real path of its root is a network path.
 */
async function localRealPath(target: string): Promise<string> {
  let todo = target
  for (let hop = 0; hop <= MAX_LINK_HOPS; hop++) {
    if (!localSpelling(todo) || (process.platform === 'win32' && !/^[a-z]:\\/i.test(todo))) throw new Refused('not-local')
    const top = path.parse(/* turbopackIgnore: true */ todo).root
    if (process.platform === 'win32' && !localSpelling(await fs.promises.realpath(/* turbopackIgnore: true */ top))) throw new Refused('not-local')
    const parts = todo.slice(top.length).split(path.sep).filter(Boolean)
    let at = top
    let next: string | null = null
    for (let i = 0; i < parts.length && next === null; i++) {
      const step = path.join(/* turbopackIgnore: true */ at, parts[i])
      if ((await fs.promises.lstat(/* turbopackIgnore: true */ step)).isSymbolicLink()) {
        const to = linkText(await fs.promises.readlink(/* turbopackIgnore: true */ step))
        if (!localSpelling(to)) throw new Refused('not-local')
        next = path.resolve(/* turbopackIgnore: true */ at, to, ...parts.slice(i + 1))
      } else at = step
    }
    if (next === null) {
      const real = await fs.promises.realpath(/* turbopackIgnore: true */ at)
      if (!localSpelling(real)) throw new Refused('not-local')
      return real
    }
    todo = next
  }
  throw new Refused('missing')
}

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
   * For a linked worktree whose repository may be outside the root: `<rel>/.git` is a file saying
   * `gitdir: <path>`. Read-only access to that folder and to its repository's `.git` is allowed,
   * on this handle only, when all of this holds: every path is on this computer; the target really
   * is a `<repo>/.git/worktrees/<name>` folder; its `gitdir` file names the same `.git` file back,
   * which a folder cannot arrange for a repository it can't write to; and its `commondir` is that
   * repository's `.git`. Otherwise nothing is allowed and the reason is returned. null: there is no
   * `.git` pointer file here. Use one handle per link, so one folder's access is never another's.
   */
  linkWorktree(rel: RelPath | ''): Promise<WorktreeLink | null>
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

  /**
   * Refuses a path with a link on it that leads outside every folder that may be read, judged from
   * the link's own text, before anything follows it: realpath and stat would go wherever it says,
   * and merely reaching a network share can send this user's Windows login there. Only the parts
   * below such a folder are looked at, so a source that is itself on a share keeps working.
   */
  async function noLinkLeads(target: string, bases: string[]): Promise<void> {
    let todo = target
    for (let hop = 0; hop <= MAX_LINK_HOPS; hop++) {
      const base = bases.filter((b) => inside(b, todo)).sort((a, b) => b.length - a.length)[0]
      if (base === undefined) {
        if (hop === 0) return // left to the checks of allow()
        throw fail('EACCES', 'outside the folder source')
      }
      const parts = path.relative(/* turbopackIgnore: true */ base, todo).split(path.sep).filter(Boolean)
      let at = base
      let next: string | null = null
      for (let i = 0; i < parts.length && next === null; i++) {
        const step = path.join(/* turbopackIgnore: true */ at, parts[i])
        let isLink: boolean
        try {
          isLink = (await fs.promises.lstat(/* turbopackIgnore: true */ step)).isSymbolicLink()
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') return
          throw e
        }
        if (!isLink) {
          at = step
          continue
        }
        const to = linkText(await fs.promises.readlink(/* turbopackIgnore: true */ step))
        // The \??\ form would pass for a folder on this drive.
        if (/^[\\/]\?\?[\\/]/.test(to)) throw fail('EACCES', 'outside the folder source')
        next = path.resolve(/* turbopackIgnore: true */ at, to, ...parts.slice(i + 1))
        if (!bases.some((b) => inside(b, next!))) throw fail('EACCES', 'outside the folder source')
      }
      if (next === null) return
      todo = next
    }
    throw fail('ELOOP', 'too many links')
  }

  /** Lexical check, then (if it exists) a check of where it really points. Returns the absolute path to use. */
  async function allow(p: string, opts: { link?: boolean } = {}): Promise<string> {
    if (typeof p !== 'string' || p.includes('\u0000')) throw fail('EINVAL', 'invalid path')
    const abs = path.resolve(/* turbopackIgnore: true */ p)
    const extra = !inside(root, abs) && inExtra(abs)
    if (!extra && !inside(root, abs)) throw fail('EACCES', 'outside the folder source')
    const rr = await realRoot()
    // For a link itself (lstat/readlink) only its folder must resolve inside; otherwise the target must.
    const probe = opts.link ? path.dirname(/* turbopackIgnore: true */ abs) : abs
    await noLinkLeads(probe, [root, rr, ...extraRoots.flatMap((x) => [x.abs, x.real])])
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

  /** The text of a small regular file, or null. The caller has decided the path may be read. */
  const shortText = async (p: string): Promise<string | null> => {
    const st = await fs.promises.stat(/* turbopackIgnore: true */ p)
    if (!st.isFile() || st.size > MAX_POINTER_BYTES) return null
    return (await fs.promises.readFile(/* turbopackIgnore: true */ p, 'utf8')).trim()
  }

  /** localRealPath, where anything but a network path is refused as the given reason. */
  const reach = async (p: string, refusal: WorktreeRefusal): Promise<string> => {
    try {
      return await localRealPath(p)
    } catch (e) {
      if (e instanceof Refused && e.reason === 'not-local') throw e
      const code = (e as NodeJS.ErrnoException).code
      throw new Refused(code === 'ENOENT' || code === 'ENOTDIR' ? refusal : 'missing')
    }
  }

  /** The path a file in a worktree's own folder names, as written and checked to be local. */
  const namedIn = async (folder: string, file: string, refusal: WorktreeRefusal): Promise<string> => {
    // The file itself may be a link: where it leads is checked before it is read.
    const real = await reach(path.join(/* turbopackIgnore: true */ folder, file), refusal)
    const value = await shortText(real)
    if (!value || value.includes('\n')) throw new Refused(refusal)
    if (!localSpelling(value)) throw new Refused('not-local')
    return value
  }

  async function checkLink(dotGit: string, written: string): Promise<WorktreeLink> {
    if (!localSpelling(written)) throw new Refused('not-local')
    const gitdir = path.resolve(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ dotGit), written)
    const realGitdir = await localRealPath(gitdir)
    const parent = path.dirname(/* turbopackIgnore: true */ realGitdir)
    const mainGit = path.dirname(/* turbopackIgnore: true */ parent)
    // Judged on where it really is: the shape "git worktree add" makes.
    if (path.basename(/* turbopackIgnore: true */ parent) !== 'worktrees' || path.basename(/* turbopackIgnore: true */ mainGit) !== '.git') throw new Refused('shape')
    if (!(await fs.promises.stat(/* turbopackIgnore: true */ realGitdir)).isDirectory()) throw new Refused('shape')

    const back = path.resolve(/* turbopackIgnore: true */ realGitdir, await namedIn(realGitdir, 'gitdir', 'back-pointer'))
    if (!samePath(await reach(back, 'back-pointer'), await localRealPath(dotGit))) throw new Refused('back-pointer')

    const commonText = await namedIn(realGitdir, 'commondir', 'commondir')
    // Reads use the spelling under gitdir; both it and the one under the real folder must be mainGit.
    const commondir = path.resolve(/* turbopackIgnore: true */ gitdir, commonText)
    for (const spelled of [path.resolve(/* turbopackIgnore: true */ realGitdir, commonText), commondir]) {
      if (!samePath(await reach(spelled, 'commondir'), mainGit)) throw new Refused('commondir')
    }

    extraRoots.push({ abs: gitdir, real: realGitdir }, { abs: commondir, real: mainGit })
    return { ok: true, gitdir, commondir }
  }

  return {
    fs: { promises },
    dir: root,
    dirFor,
    async linkWorktree(rel) {
      const dotGit = path.join(/* turbopackIgnore: true */ dirFor(rel), '.git')
      let pointer: string | null
      try {
        const abs = await allow(dotGit, { link: true })
        // A .git that is itself a link is not what git makes, and is not a pointer file.
        if (!(await fs.promises.lstat(/* turbopackIgnore: true */ abs)).isFile()) return null
        pointer = await shortText(abs)
      } catch {
        return null
      }
      if (!pointer?.startsWith('gitdir:') || pointer.includes('\n')) return null
      try {
        return await checkLink(dotGit, pointer.slice('gitdir:'.length).trim())
      } catch (e) {
        // Anything that can't be looked at counts as not there.
        return { ok: false, refused: e instanceof Refused ? e.reason : 'missing' }
      }
    },
  }
}
