/** Finding repositories under a folder source (read-only; no .git folder is ever written). */
import path from 'node:path'

import type { PromiseFsClient } from 'isomorphic-git'

import { gitdirPointer, namesWorktree } from '../storage/gitFs'
import { LINK_CHECK_TIMEOUT_MS, linkedHandle } from './handle'
import type { GitFsHandle, RepoLocation } from './types'

type Fs = PromiseFsClient['promises']
const pfs = (h: GitFsHandle): Fs => (h.fs as PromiseFsClient).promises

const MAX_DEPTH = 4
const MAX_DIRS = 5000
const SKIP = new Set(['.git', 'node_modules'])
/** All link checks of one detection together; past it, the rest count as 'missing' until the next one. */
const LINK_BUDGET_MS = 20_000

async function isDir(fs: Fs, p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isDirectory()
  } catch {
    return false
  }
}

/** HEAD, `.git` and `commondir` are one short line. They are read on the server thread, so a longer file is not read. */
const MAX_POINTER_BYTES = 4096

/** The rest of the first line starting with `label`, trimmed. No pattern that can backtrack on a hostile line. */
function afterLabel(text: string, label: string): string | null {
  for (const line of text.split('\n')) if (line.startsWith(label)) return line.slice(label.length).trim() || null
  return null
}

async function readText(fs: Fs, p: string): Promise<string | null> {
  try {
    if ((await fs.stat(p)).size > MAX_POINTER_BYTES) return null
    return String(await fs.readFile(p, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Whether an already resolved path is outside the root. Only the resolved place counts: git may write
 * a network spelling for a worktree wholly inside a source that is itself on a share.
 */
export function leavesRoot(p: Pick<path.PlatformPath, 'relative' | 'isAbsolute' | 'sep'>, root: string, target: string): boolean {
  const rel = p.relative(root, target)
  return rel === '..' || rel.startsWith('..' + p.sep) || p.isAbsolute(rel)
}

/** Reads a `.git` entry at `workDir`: a folder, or a file "gitdir: <path>" (linked worktree or submodule). */
export async function locateGit(h: GitFsHandle, workDir: string, rootRelPath: string, budget = { linkMsLeft: LINK_BUDGET_MS }): Promise<RepoLocation | null> {
  const fs = pfs(h)
  const dotGit = path.join(workDir, '.git')
  let st
  try {
    st = await fs.lstat(dotGit)
  } catch {
    return null
  }
  if (st.isDirectory()) {
    if ((await readText(fs, path.join(dotGit, 'HEAD'))) === null) return null
    return { rootRelPath, workDir, gitdir: dotGit, commondir: dotGit, linkedWorktree: false }
  }
  const text = await readText(fs, dotGit)
  const pointer = text ? gitdirPointer(text) : null
  if (pointer === null) return null
  const gitdir = path.resolve(workDir, pointer)
  // Judged from the text, so nothing outside the root is touched before the link is checked.
  if (leavesRoot(path, h.dir, gitdir)) {
    // Only a worktree is followed out of the folder. Anything else (a submodule of a repository
    // outside it, say) is not a repository here, and nothing out there is looked at.
    if (!h.source || !namesWorktree(gitdir)) return null
    const refused = (linkRefused: NonNullable<RepoLocation['linkRefused']>): RepoLocation => ({ rootRelPath, workDir, gitdir: '', commondir: '', linkedWorktree: false, linkRefused })
    if (budget.linkMsLeft <= 0) return refused('missing')
    const started = performance.now()
    // On a handle of its own: this one never gains access to anything outside the root.
    const link = await linkedHandle(h.source, rootRelPath, Math.min(LINK_CHECK_TIMEOUT_MS, budget.linkMsLeft)).then((l) => l.link, () => null)
    budget.linkMsLeft -= performance.now() - started
    if (!link) return null
    if (!link.ok) return refused(link.refused)
    return { rootRelPath, workDir, gitdir: link.gitdir, commondir: link.commondir, linkedWorktree: true, outsideRoot: true, repoKey: link.repoKey }
  }
  if ((await readText(fs, path.join(gitdir, 'HEAD'))) === null) return null
  const common = await readText(fs, path.join(gitdir, 'commondir'))
  const commondir = common && common.trim() ? path.resolve(gitdir, common.trim()) : gitdir
  return { rootRelPath, workDir, gitdir, commondir, linkedWorktree: commondir !== gitdir }
}

const toRel = (root: string, dir: string): string => path.relative(root, dir).split(path.sep).join('/')

/**
 * Repos at the source root and in folders below it (up to 4 levels). A found repo is not searched
 * further. Unreadable folders are skipped, never fatal.
 */
export async function detectRepos(h: GitFsHandle): Promise<RepoLocation[]> {
  const fs = pfs(h)
  const found: RepoLocation[] = []
  let queue: string[] = [h.dir]
  let seen = 0
  const budget = { linkMsLeft: LINK_BUDGET_MS }
  for (let depth = 0; depth <= MAX_DEPTH && queue.length; depth++) {
    const next: string[] = []
    for (const dir of queue) {
      if (++seen > MAX_DIRS) return found
      const loc = await locateGit(h, dir, toRel(h.dir, dir), budget)
      if (loc) {
        found.push(loc)
        // A refused link is listed but is no repository: what is below it is still searched.
        if (!loc.linkRefused) continue
      }
      if (depth === MAX_DEPTH) continue
      let names: string[]
      try {
        names = (await fs.readdir(dir)) as string[]
      } catch {
        continue
      }
      for (const name of names) {
        if (SKIP.has(name)) continue
        const p = path.join(dir, name)
        if (await isDir(fs, p)) next.push(p)
      }
    }
    queue = next
  }
  return found
}

/** The checkout's own HEAD: a branch name, or a detached commit id. */
export async function readHead(h: GitFsHandle, loc: RepoLocation): Promise<{ branch: string | null; oid: string | null }> {
  const text = await readText(pfs(h), path.join(loc.gitdir, 'HEAD'))
  if (!text) return { branch: null, oid: null }
  const ref = afterLabel(text, 'ref:')
  if (ref?.startsWith('refs/heads/') && ref.length > 11) return { branch: ref.slice(11), oid: null }
  const oid = /^([0-9a-f]{40,64})\s*$/m.exec(text)
  return { branch: null, oid: oid ? oid[1] : null }
}
