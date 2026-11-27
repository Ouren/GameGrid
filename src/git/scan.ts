/**
 * Reads one repository with isomorphic-git: branches, tags, HEAD, the bounded commit log and the
 * changed paths of each commit (against the first parent). Read-only. A bad repo gives a typed
 * GitReadError, never a crash.
 */
import { createHash } from 'node:crypto'

import git from 'isomorphic-git'
import type { PromiseFsClient } from 'isomorphic-git'

import { readHead } from './repo'
import { DEFAULT_GIT_LIMITS } from './types'
import type { GitFsHandle, GitLimits, RepoLocation, RepoSnapshot, ScannedCommit } from './types'

export class GitReadError extends Error {
  constructor(readonly kind: 'corrupt' | 'unsupported', message: string) {
    super(message)
    this.name = 'GitReadError'
  }
}

/** `GG-<n>` names a version, `GGT-<n>` a task ref. `\bGG-` can't match inside `GGT-`. */
const EXPLICIT = /\b(GGT?)-(\d{1,9})\b/g
export function explicitRefs(message: string): string[] {
  return [...new Set([...message.matchAll(EXPLICIT)].map((m) => `${m[1]}-${Number(m[2])}`))]
}

/** `cache` is shared by every call of one read: without it isomorphic-git parses the pack index again each time. */
type Ctx = { fs: PromiseFsClient; dir: string; gitdir: string; cache: object }
const ctxOf = (h: GitFsHandle, loc: RepoLocation): Ctx => ({ fs: h.fs as PromiseFsClient, dir: loc.workDir, gitdir: loc.commondir, cache: {} })

type TreeEntry = Awaited<ReturnType<typeof git.readTree>>['tree'][number]
type Tree = Map<string, TreeEntry>

/**
 * Bounded by the total number of entries held, not the number of trees: in a game repo one flat
 * asset folder can have tens of thousands of entries and a new version in most commits.
 */
export const TREE_MEMO_ENTRIES = 200_000

/**
 * Trees already read: a commit's tree is read again as its child's parent. The least recently
 * used go first; a tree bigger than the whole cap is not kept.
 */
export function createTreeMemo(maxEntries: number = TREE_MEMO_ENTRIES) {
  const trees = new Map<string, Tree>()
  let held = 0
  let peak = 0
  let hits = 0
  return {
    get(oid: string): Tree | undefined {
      const tree = trees.get(oid)
      if (tree) {
        hits++
        trees.delete(oid)
        trees.set(oid, tree) // now the newest
      }
      return tree
    },
    set(oid: string, tree: Tree): void {
      if (trees.has(oid) || tree.size > maxEntries) return
      for (const [old, dropped] of trees) {
        if (held + tree.size <= maxEntries) break
        trees.delete(old)
        held -= dropped.size
      }
      trees.set(oid, tree)
      held += tree.size
      peak = Math.max(peak, held)
    },
    /** Entries held now, the most ever held, and reads saved. */
    stats: () => ({ held, peak, hits, trees: trees.size }),
  }
}
export type TreeMemo = ReturnType<typeof createTreeMemo>

/**
 * Files that differ between two trees (a null side is an empty tree). A subtree is read only when
 * its id differs. git.walk isn't used here: it reads every child tree before the caller can skip it,
 * which in a project with many folders costs hundreds of reads for each commit.
 */
async function changedPaths(c: Ctx, memo: TreeMemo, tree: string, parentTree: string | null, cap: number): Promise<{ paths: string[]; truncated: boolean }> {
  const paths: string[] = []
  let truncated = false
  const entries = async (oid: string | null): Promise<Tree> => {
    if (oid === null) return new Map()
    let found = memo.get(oid)
    if (!found) {
      found = new Map((await git.readTree({ ...c, oid })).tree.map((e) => [e.path, e]))
      memo.set(oid, found)
    }
    return found
  }
  const visit = async (before: string | null, after: string | null, prefix: string): Promise<void> => {
    const [a, b] = [await entries(before), await entries(after)]
    for (const name of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      if (truncated) return
      const [x, y] = [a.get(name), b.get(name)]
      if (x && y && x.oid === y.oid && x.type === y.type) continue // nothing below changed
      const path = prefix + name
      if (x?.type === 'blob' || y?.type === 'blob') {
        if (paths.length >= cap) truncated = true // added, removed, changed, or type swapped
        else paths.push(path)
      }
      const [from, to] = [x?.type === 'tree' ? x.oid : null, y?.type === 'tree' ? y.oid : null]
      if (from !== null || to !== null) await visit(from, to, path + '/')
    }
  }
  await visit(parentTree, tree, '')
  return { paths, truncated }
}

export interface RepoRefs {
  headBranch: string | null
  headOid: string | null
  defaultBranch: string | null
  branches: { name: string; oid: string }[]
  tags: { name: string; oid: string }[]
  originUrl: string | null
  /** Changes whenever HEAD or any branch or tag tip moves. */
  refsHash: string
}

/** Refs only (no log, no diffs): the cheap check for "did anything move". */
export async function readRefs(h: GitFsHandle, loc: RepoLocation): Promise<RepoRefs> {
  const c = ctxOf(h, loc)
  try {
    await c.fs.promises.stat(loc.commondir + '/objects') // a missing or emptied repo is an error, not an empty repo
    const head = await readHead(h, loc)
    const branches: RepoRefs['branches'] = []
    for (const name of await git.listBranches(c)) {
      try {
        branches.push({ name, oid: await git.resolveRef({ ...c, ref: `refs/heads/${name}` }) })
      } catch {
        /* a broken ref is skipped; the rest still reads */
      }
    }
    const tags: RepoRefs['tags'] = []
    for (const name of await git.listTags(c)) {
      try {
        const oid = await git.resolveRef({ ...c, ref: `refs/tags/${name}` })
        let target = oid
        try {
          target = (await git.readTag({ ...c, oid })).tag.object // annotated tag: point at the commit
        } catch {
          /* lightweight tag */
        }
        tags.push({ name, oid: target })
      } catch {
        /* skip */
      }
    }
    const headOid = head.branch ? (branches.find((b) => b.name === head.branch)?.oid ?? null) : head.oid
    const defaultBranch =
      head.branch ?? ['main', 'master'].find((n) => branches.some((b) => b.name === n)) ?? branches[0]?.name ?? null
    let originUrl: string | null = null
    try {
      originUrl = ((await git.getConfig({ ...c, path: 'remote.origin.url' })) as string | undefined) ?? null
    } catch {
      /* no config */
    }
    const refsHash = createHash('sha1')
      .update(JSON.stringify([head.branch, headOid, branches.map((b) => [b.name, b.oid]), tags.map((t) => [t.name, t.oid])]))
      .digest('hex')
    return { headBranch: head.branch, headOid, defaultBranch, branches, tags, originUrl, refsHash }
  } catch (e) {
    throw new GitReadError('corrupt', e instanceof Error ? e.name : 'unreadable repository')
  }
}

/** Reads the repo. Commit ids in `known` are skipped, so their diffs aren't recomputed. */
export async function readRepo(
  h: GitFsHandle,
  loc: RepoLocation,
  opts: { known?: ReadonlySet<string>; limits?: Partial<GitLimits>; treeMemo?: TreeMemo } = {},
): Promise<RepoSnapshot> {
  const lim: GitLimits = { ...DEFAULT_GIT_LIMITS, ...opts.limits }
  const known = opts.known ?? new Set<string>()
  const c = ctxOf(h, loc)
  const refs = await readRefs(h, loc)
  try {
    const seen = new Set<string>()
    const memo = opts.treeMemo ?? createTreeMemo()
    const trees = new Map<string, string>() // commit id -> its tree, so a parent already listed is not read again
    const commits: ScannedCommit[] = []
    let truncated = false
    const starts = refs.branches.map((b) => b.oid)
    if (refs.headOid && !starts.includes(refs.headOid)) starts.push(refs.headOid)
    for (const start of starts) {
      const log = await git.log({ ...c, ref: start, depth: lim.maxCommitsPerBranch + 1 })
      if (log.length > lim.maxCommitsPerBranch) {
        truncated = true
        log.length = lim.maxCommitsPerBranch
      }
      for (const entry of log) trees.set(entry.oid, entry.commit.tree)
      for (const entry of log) {
        if (seen.has(entry.oid)) continue
        seen.add(entry.oid)
        if (known.has(entry.oid)) continue
        const parents = entry.commit.parent
        let diff = { paths: [] as string[], truncated: false }
        try {
          const parentTree = parents[0] ? (trees.get(parents[0]) ?? (await git.readCommit({ ...c, oid: parents[0] })).commit.tree) : null
          diff = await changedPaths(c, memo, entry.commit.tree, parentTree, lim.maxPathsPerCommit)
        } catch {
          truncated = true // an unreadable commit is still listed, without paths
        }
        if (diff.truncated) truncated = true
        const message = entry.commit.message.slice(0, lim.maxMessageChars)
        commits.push({
          oid: entry.oid,
          message,
          authorName: entry.commit.author.name, // no email is kept
          authoredAt: new Date(entry.commit.author.timestamp * 1000).toISOString(),
          parents,
          changedPaths: diff.paths,
          explicitRefs: explicitRefs(message),
        })
      }
    }
    commits.sort((a, b) => b.authoredAt.localeCompare(a.authoredAt))
    return {
      defaultBranch: refs.defaultBranch,
      headOid: refs.headOid,
      branches: refs.branches,
      tags: refs.tags,
      refsHash: refs.refsHash,
      commits,
      truncated,
      originUrl: refs.originUrl,
    }
  } catch (e) {
    throw new GitReadError('corrupt', e instanceof Error ? e.name : 'unreadable repository')
  }
}
