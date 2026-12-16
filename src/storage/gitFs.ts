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
import { createHash } from 'node:crypto'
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
 * A path as Windows will read it: dots and spaces at the end of a name are dropped there, so
 * "root./x" is "root\x" on disk. Done before any path is judged. null: a name that is nothing but
 * dots and spaces.
 */
function asWindowsReads(p: string): string | null {
  if (process.platform !== 'win32') return p
  const parts = p.split(/([\\/])/)
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i] === '' || parts[i] === '.' || parts[i] === '..' || parts[i] === '?') continue
    let end = parts[i].length
    while (end > 0 && (parts[i][end - 1] === '.' || parts[i][end - 1] === ' ')) end--
    if (end === 0) return null
    parts[i] = parts[i].slice(0, end)
  }
  return parts.join('')
}

/** What a .git file points at, as written: its one "gitdir: <path>" line. Both detection and linking use this. */
export function gitdirPointer(text: string): string | null {
  const line = text.trim()
  if (!line.startsWith('gitdir:') || line.includes('\n')) return null
  return asWindowsReads(line.slice('gitdir:'.length).trim()) || null
}

/** Whether a path names a <repo>/.git/worktrees/<name> folder, judged from the text alone. */
export function namesWorktree(gitdir: string): boolean {
  const parent = path.dirname(/* turbopackIgnore: true */ gitdir)
  return samePath(path.basename(/* turbopackIgnore: true */ parent), 'worktrees') && samePath(path.basename(path.dirname(/* turbopackIgnore: true */ parent)), '.git')
}

const driveOf = (p: string): string | null => (/^[a-z]:/i.test(p) ? p.slice(0, 2).toLowerCase() : null)

/**
 * Refuses a path that may not be on this computer, from its text, before any file call is given it.
 * On Windows only the drives in "drives" are let through (the added folder's own and the system's):
 * a drive letter can be a network drive, and asking about one can reconnect it with stored
 * credentials, or hang.
 */
function assertLocal(p: string, drives: ReadonlySet<string>): void {
  if (!localSpelling(p)) throw new Refused('not-local')
  if (process.platform === 'win32' && !(/^[a-z]:\\/i.test(p) && drives.has(driveOf(p) ?? ''))) throw new Refused('not-local')
}

/**
 * Walks an absolute path one part at a time and returns the first link on it (with its folder and
 * what follows), or null when there is none. Throws as lstat does for a missing part.
 */
async function firstLink(target: string): Promise<{ link: string; folder: string; rest: string[] } | null> {
  const top = path.parse(/* turbopackIgnore: true */ target).root
  const parts = target.slice(top.length).split(path.sep).filter(Boolean)
  let at = top
  for (let i = 0; i < parts.length; i++) {
    const step = path.join(/* turbopackIgnore: true */ at, parts[i])
    if ((await fs.promises.lstat(/* turbopackIgnore: true */ step)).isSymbolicLink()) return { link: step, folder: at, rest: parts.slice(i + 1) }
    at = step
  }
  return null
}

/** Where a local path really leads. A link on the way that leads off this computer is refused before anything follows it. */
async function localRealPath(target: string, drives: ReadonlySet<string>): Promise<string> {
  let todo = target
  for (let hop = 0; hop <= MAX_LINK_HOPS; hop++) {
    assertLocal(todo, drives)
    const found = await firstLink(todo)
    if (!found) {
      const real = await fs.promises.realpath(/* turbopackIgnore: true */ todo)
      assertLocal(real, drives)
      return real
    }
    const to = linkText(await fs.promises.readlink(/* turbopackIgnore: true */ found.link))
    if (!localSpelling(to)) throw new Refused('not-local')
    todo = path.resolve(/* turbopackIgnore: true */ found.folder, to, ...found.rest)
  }
  throw new Refused('missing')
}

export const LEDGER_BRANCH = 'gamegrid-state'
export const LEDGER_REF = 'refs/heads/gamegrid-state'

function isAllowedLedgerWritePath(abs: string, kind: 'mkdir' | 'write' | 'unlink' | 'rmdir'): boolean {
  const norm = abs.replace(/\\/g, '/')
  const marker = '/.git/'
  const idx = norm.lastIndexOf(marker)
  if (idx < 0) return false
  const rel = norm.slice(idx + marker.length)
  if (kind === 'mkdir') {
    return rel === 'objects' || rel.startsWith('objects/') || rel === 'refs' || rel === 'refs/heads'
  }
  return (
    rel.startsWith('objects/') ||
    rel === 'refs/heads/gamegrid-state' ||
    rel === 'refs/heads/gamegrid-state.lock'
  )
}

export interface GitFsPromises {
  readFile(p: string, opts?: unknown): Promise<Uint8Array | string>
  readdir(p: string, opts?: unknown): Promise<string[]>
  stat(p: string): Promise<fs.Stats>
  lstat(p: string): Promise<fs.Stats>
  readlink(p: string): Promise<string>
  writeFile(p: string, data?: unknown, opts?: unknown): Promise<void>
  unlink(p: string): Promise<void>
  mkdir(p: string, opts?: unknown): Promise<void>
  rmdir(p: string): Promise<void>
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
   * `gitdir: <path>`, with no link on the way to what it names. Read-only access to that folder and to its repository's `.git` is allowed,
   * on this handle only, when all of this holds: every path is on this computer; the target really
   * is a `<repo>/.git/worktrees/<name>` folder; its `gitdir` file names the same `.git` file back,
   * which a folder cannot arrange for a repository it can't write to; and its `commondir` is that
   * repository's `.git`. Otherwise nothing is allowed and the reason is returned. null: there is no
   * `.git` file here that names a worktree folder. Use one handle per link, so one folder's access is never another's.
   */
  linkWorktree(rel: RelPath | ''): Promise<WorktreeLink | null>
}

export function gitFs(source: FolderSource, opts: { allowLedgerWrites?: boolean } = {}): GitFs {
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

  const allowLedgerWrites = opts.allowLedgerWrites === true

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
    async writeFile(p, data, wOpts) {
      if (!allowLedgerWrites) throw fail('EROFS', 'read-only: writeFile')
      const abs = await allow(p)
      if (!isAllowedLedgerWritePath(abs, 'write')) throw fail('EROFS', 'writeFile restricted to gamegrid-state objects and ref')
      await fs.promises.writeFile(/* turbopackIgnore: true */ abs, data as never, wOpts as never)
    },
    async unlink(p) {
      if (!allowLedgerWrites) throw fail('EROFS', 'read-only: unlink')
      const abs = await allow(p, { link: true })
      if (!isAllowedLedgerWritePath(abs, 'unlink')) throw fail('EROFS', 'unlink restricted to gamegrid-state objects and ref')
      await fs.promises.unlink(/* turbopackIgnore: true */ abs)
    },
    async mkdir(p, mOpts) {
      if (!allowLedgerWrites) throw fail('EROFS', 'read-only: mkdir')
      const abs = await allow(p)
      if (!isAllowedLedgerWritePath(abs, 'mkdir')) throw fail('EROFS', 'mkdir restricted to gamegrid-state objects and refs')
      await fs.promises.mkdir(/* turbopackIgnore: true */ abs, mOpts as never)
    },
    async rmdir(p) {
      if (!allowLedgerWrites) throw fail('EROFS', 'read-only: rmdir')
      const abs = await allow(p)
      if (!isAllowedLedgerWritePath(abs, 'rmdir')) throw fail('EROFS', 'rmdir restricted to gamegrid-state objects')
      await fs.promises.rmdir(/* turbopackIgnore: true */ abs)
    },
    rm: refuseWrite('rm'),
    symlink: refuseWrite('symlink'),
    chmod: refuseWrite('chmod'),
  }

  const dirFor = (rel: RelPath | '') => toAbs(source, assertRelPath(rel))

  /** The drives a link may be on: the added folder's own (as spelled and as it really is) and the system's. */
  const linkDrives = async (): Promise<ReadonlySet<string>> =>
    new Set([driveOf(root), driveOf(await realRoot()), driveOf(process.env.SystemDrive ?? '')].filter((d): d is string => d !== null))

  /** The text of a small regular file, or null. The caller has decided the path may be read. */
  const shortText = async (p: string): Promise<string | null> => {
    const st = await fs.promises.stat(/* turbopackIgnore: true */ p)
    if (!st.isFile() || st.size > MAX_POINTER_BYTES) return null
    return (await fs.promises.readFile(/* turbopackIgnore: true */ p, 'utf8')).trim()
  }

  /** An absent file fails the given check. Any other trouble looking proves nothing: 'missing'. */
  const refusedAs = (e: unknown, absent: WorktreeRefusal): Refused => {
    if (e instanceof Refused) return e
    const code = (e as NodeJS.ErrnoException).code
    return new Refused(code === 'ENOENT' || code === 'ENOTDIR' ? absent : 'missing')
  }

  /** localRealPath, with its errors turned into refusals. */
  const reach = async (p: string, drives: ReadonlySet<string>, absent: WorktreeRefusal): Promise<string> => {
    try {
      return await localRealPath(p, drives)
    } catch (e) {
      throw refusedAs(e, absent)
    }
  }

  /** Requires a local path with no link anywhere on it, which is what git itself makes. */
  const plain = async (p: string, drives: ReadonlySet<string>, absent: WorktreeRefusal): Promise<void> => {
    assertLocal(p, drives)
    let found
    try {
      found = await firstLink(p)
    } catch (e) {
      throw refusedAs(e, absent)
    }
    if (found) throw new Refused('shape')
  }

  /** The path a file in a worktree's own folder names. The file is not read through any link. */
  const namedIn = async (folder: string, file: string, drives: ReadonlySet<string>, refusal: WorktreeRefusal): Promise<string> => {
    const p = path.join(/* turbopackIgnore: true */ folder, file)
    await plain(p, drives, refusal)
    const text = await shortText(p).catch((e) => {
      throw refusedAs(e, refusal)
    })
    const value = text && !text.includes('\n') ? asWindowsReads(text) : null
    if (!value) throw new Refused(refusal)
    if (!localSpelling(value)) throw new Refused('not-local')
    return value
  }

  async function checkLink(dotGit: string, gitdir: string): Promise<WorktreeLink> {
    const drives = await linkDrives()
    // Nothing is read from the worktree folder until the whole way to it is known to hold no link.
    await plain(gitdir, drives, 'missing')
    if (!(await fs.promises.stat(/* turbopackIgnore: true */ gitdir)).isDirectory()) throw new Refused('shape')
    const realGitdir = await reach(gitdir, drives, 'missing')
    if (!namesWorktree(realGitdir)) throw new Refused('shape')
    const mainGit = path.dirname(path.dirname(/* turbopackIgnore: true */ realGitdir))

    const back = path.resolve(/* turbopackIgnore: true */ gitdir, await namedIn(gitdir, 'gitdir', drives, 'back-pointer'))
    if (!samePath(await reach(back, drives, 'back-pointer'), await reach(dotGit, drives, 'back-pointer'))) throw new Refused('back-pointer')

    const commondir = path.resolve(/* turbopackIgnore: true */ gitdir, await namedIn(gitdir, 'commondir', drives, 'commondir'))
    await plain(commondir, drives, 'commondir')
    if (!samePath(await reach(commondir, drives, 'commondir'), mainGit)) throw new Refused('commondir')

    extraRoots.push({ abs: gitdir, real: realGitdir }, { abs: commondir, real: mainGit })
    // Which repository this is, without saying where it is.
    const repoKey = createHash('sha256').update(process.platform === 'win32' ? mainGit.toLowerCase() : mainGit).digest('hex')
    return { ok: true, gitdir, commondir, repoKey }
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
      const written = pointer === null ? null : gitdirPointer(pointer)
      if (written === null) return null
      const gitdir = path.resolve(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ dotGit), written)
      // Anything else (a submodule's git data, say) is not a worktree: nothing to link, nothing refused.
      if (!namesWorktree(gitdir)) return null
      try {
        if (!localSpelling(written)) throw new Refused('not-local')
        return await checkLink(dotGit, gitdir)
      } catch (e) {
        // Anything that can't be looked at counts as not there.
        return { ok: false, refused: e instanceof Refused ? e.reason : 'missing' }
      }
    },
  }
}
