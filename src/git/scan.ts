/**
 * Reads one repository with isomorphic-git: branches, tags, HEAD, the bounded commit log and the
 * changed paths of each commit (against the first parent). Read-only. A bad repo gives a typed
 * GitReadError, never a crash.
 */
import { createHash } from 'node:crypto'

import git from 'isomorphic-git'
import type { PromiseFsClient } from 'isomorphic-git'

import { listRefs } from './refs'
import { readHead } from './repo'
import { DEFAULT_GIT_LIMITS, MAX_OBJECT_BYTES, MAX_PARENTS, MAX_QUEUE, MAX_URL_CHARS } from './types'
import type { GitFsHandle, GitLimits, RepoLocation, RepoSnapshot, ScannedCommit } from './types'

/** isomorphic-git hands on whatever text follows "parent" or "object", so ids are checked before they are kept. */
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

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
async function changedPaths(
  c: Ctx,
  memo: TreeMemo,
  tree: string,
  parentTree: string | null,
  cap: number,
  charCap: number,
  outOfTime: () => boolean,
): Promise<{ paths: string[]; chars: number; truncated: boolean }> {
  let chars = 0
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
    if (outOfTime()) throw new TimeUp()
    const [a, b] = [await entries(before), await entries(after)]
    for (const name of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      if (truncated) return
      const [x, y] = [a.get(name), b.get(name)]
      if (x && y && x.oid === y.oid && x.type === y.type) continue // nothing below changed
      const path = prefix + name
      if (path.length > 4096) {
        truncated = true
        return
      }
      if (x?.type === 'blob' || y?.type === 'blob') {
        if (paths.length >= cap || chars + path.length > charCap) truncated = true // added, removed, changed, or type swapped
        else {
          paths.push(path)
          chars += path.length
        }
      }
      const [from, to] = [x?.type === 'tree' ? x.oid : null, y?.type === 'tree' ? y.oid : null]
      if (from !== null || to !== null) await visit(from, to, path + '/')
    }
  }
  await visit(parentTree, tree, '')
  return { paths, chars, truncated }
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
  /** There are more branches or tags than are read. */
  tooManyRefs: boolean
}

/** Throws before a commit or tag too big to parse safely reaches the parser. */
async function assertParsable(c: Ctx, oid: string): Promise<void> {
  const { object } = await git.readObject({ ...c, oid, format: 'content' })
  if ((object as Uint8Array).length > MAX_OBJECT_BYTES) throw new Error('object too large')
}

/** Refs only (no log, no diffs): the cheap check for "did anything move". */
export async function readRefs(h: GitFsHandle, loc: RepoLocation): Promise<RepoRefs> {
  const c = ctxOf(h, loc)
  try {
    await c.fs.promises.stat(loc.commondir + '/objects') // a missing or emptied repo is an error, not an empty repo
    const checkout = await readHead(h, loc)
    const listed = await listRefs(c.fs, loc.commondir, checkout.branch)
    const tags: RepoRefs['tags'] = []
    for (const t of listed.tags) {
      let target = t.peeled ?? t.oid
      if (t.peeled === undefined) {
        try {
          await assertParsable(c, t.oid)
          const named = (await git.readTag({ ...c, oid: t.oid })).tag.object // annotated tag: point at the commit
          if (OBJECT_ID.test(named)) target = named
        } catch {
          /* lightweight tag */
        }
      }
      tags.push({ name: t.name, oid: target })
    }
    const branches = listed.branches.map((b) => ({ name: b.name, oid: b.oid }))
    const headOid = checkout.branch ? (branches.find((b) => b.name === checkout.branch)?.oid ?? null) : checkout.oid
    const defaultBranch =
      checkout.branch ?? ['main', 'master'].find((n) => branches.some((b) => b.name === n)) ?? branches[0]?.name ?? null
    let originUrl: string | null = null
    try {
      originUrl = ((await git.getConfig({ ...c, path: 'remote.origin.url' })) as string | undefined) ?? null
    } catch {
      /* no config */
    }
    if (originUrl !== null && (typeof originUrl !== 'string' || originUrl.length > MAX_URL_CHARS)) originUrl = null
    // packedHash covers refs past the cap too, so a change to one of those is still noticed.
    const refsHash = createHash('sha1')
      .update(
        JSON.stringify([
          checkout.branch,
          headOid,
          branches.map((b) => [b.name, b.oid]),
          listed.tags.map((t) => [t.name, t.oid]),
          listed.packedHash,
          listed.total,
        ]),
      )
      .digest('hex')
    return { headBranch: checkout.branch, headOid, defaultBranch, branches, tags, originUrl, refsHash, tooManyRefs: listed.tooMany }
  } catch (e) {
    throw new GitReadError('corrupt', e instanceof Error ? e.name : 'unreadable repository')
  }
}

type CommitData = Awaited<ReturnType<typeof git.readCommit>>['commit']
interface Pending {
  oid: string
  commit: CommitData
}

/** Newest committer time first, so a walk lists history much as git log does. */
function createQueue() {
  const items: Pending[] = []
  const time = (i: number) => items[i].commit.committer?.timestamp || 0
  const swap = (i: number, j: number) => ([items[i], items[j]] = [items[j], items[i]])
  return {
    size: () => items.length,
    push(item: Pending) {
      items.push(item)
      for (let i = items.length - 1; i > 0; ) {
        const up = (i - 1) >> 1
        if (time(up) >= time(i)) break
        swap(i, up)
        i = up
      }
    },
    pop(): Pending | undefined {
      const top = items[0]
      const last = items.pop()
      if (!items.length || !last) return top
      items[0] = last
      for (let i = 0; ; ) {
        let big = i
        for (const k of [2 * i + 1, 2 * i + 2]) if (k < items.length && time(k) > time(big)) big = k
        if (big === i) return top
        swap(i, big)
        i = big
      }
    },
  }
}

class TimeUp extends Error {}

/**
 * Reads the repo. Commit ids in `known` are skipped, so their diffs aren't recomputed. All branch
 * tips share one set of walked commits: each commit is listed once, and a tip's walk ends where it
 * meets one already walked. Once `outOfTime` says so, what was read is returned with `timedOut`.
 */
export async function readRepo(
  h: GitFsHandle,
  loc: RepoLocation,
  opts: { known?: ReadonlySet<string>; limits?: Partial<GitLimits>; treeMemo?: TreeMemo; outOfTime?: () => boolean; refs?: RepoRefs } = {},
): Promise<RepoSnapshot> {
  const lim: GitLimits = { ...DEFAULT_GIT_LIMITS, ...opts.limits }
  const known = opts.known ?? new Set<string>()
  const outOfTime = opts.outOfTime ?? (() => false)
  const c = ctxOf(h, loc)
  const refs = opts.refs ?? (await readRefs(h, loc))
  try {
    const seen = new Set<string>()
    const memo = opts.treeMemo ?? createTreeMemo()
    const trees = new Map<string, string>() // commit id -> its tree, so a parent already read is not read again
    const commits: ScannedCommit[] = []
    let truncated = refs.tooManyRefs
    let timedOut = false
    let pathsLeft = lim.maxPathsTotal
    let charsLeft = lim.maxPathCharsTotal
    const load = async (oid: string): Promise<CommitData> => {
      await assertParsable(c, oid)
      const { commit } = await git.readCommit({ ...c, oid })
      trees.set(oid, commit.tree)
      return commit
    }
    // HEAD first, so the checked-out history is what a cap or the time limit keeps.
    const tips = [...new Set([...(refs.headOid ? [refs.headOid] : []), ...refs.branches.map((b) => b.oid)])]
    let readableTips = 0
    walk: for (const tip of tips) {
      if (seen.has(tip)) {
        readableTips++
        continue
      }
      if (outOfTime()) {
        timedOut = true
        break
      }
      const queue = createQueue()
      try {
        queue.push({ oid: tip, commit: await load(tip) })
        readableTips++
      } catch {
        truncated = true // a tip that points nowhere is skipped; the rest still reads
        continue
      }
      let taken = 0
      const queued = new Set<string>([tip]) // a parent named many times is loaded once
      for (let next = queue.pop(); next; next = queue.pop()) {
        const { oid, commit } = next
        if (seen.has(oid)) continue
        if (outOfTime()) {
          timedOut = true
          break walk
        }
        if (seen.size >= lim.maxCommitsTotal) {
          truncated = true
          break walk
        }
        if (taken >= lim.maxCommitsPerBranch) {
          truncated = true
          break
        }
        seen.add(oid)
        taken++
        const parents = commit.parent.slice(0, MAX_PARENTS).filter((p) => OBJECT_ID.test(p))
        if (parents.length < commit.parent.length) truncated = true
        for (const parent of parents) {
          if (seen.has(parent) || queued.has(parent)) continue // already walked or waiting
          if (outOfTime()) break
          if (queue.size() >= MAX_QUEUE) {
            truncated = true
            break
          }
          queued.add(parent)
          try {
            queue.push({ oid: parent, commit: await load(parent) })
          } catch {
            truncated = true // a shallow clone, or a missing object
          }
        }
        if (known.has(oid)) continue
        let diff = { paths: [] as string[], chars: 0, truncated: false }
        try {
          const parentTree = parents[0] ? (trees.get(parents[0]) ?? (await load(parents[0])).tree) : null
          diff = await changedPaths(c, memo, commit.tree, parentTree, Math.min(lim.maxPathsPerCommit, pathsLeft), charsLeft, outOfTime)
          pathsLeft -= diff.paths.length
          charsLeft -= diff.chars
        } catch (e) {
          if (e instanceof TimeUp) {
            timedOut = true // left out whole, so a later read diffs it properly
            break walk
          }
          truncated = true // an unreadable commit is still listed, without paths
        }
        if (diff.truncated) truncated = true
        const message = commit.message.slice(0, lim.maxMessageChars)
        // A nonsense date must not fail the whole read: that would repeat it on every poll.
        const when = new Date((commit.author?.timestamp ?? 0) * 1000)
        commits.push({
          oid,
          message,
          authorName: String(commit.author?.name ?? '').slice(0, 200), // no email is kept
          authoredAt: (Number.isNaN(when.getTime()) ? new Date(0) : when).toISOString(),
          parents,
          changedPaths: diff.paths,
          explicitRefs: explicitRefs(message),
        })
      }
    }
    if (tips.length && !readableTips && !timedOut) throw new Error('no readable branch')
    commits.sort((a, b) => b.authoredAt.localeCompare(a.authoredAt))
    return {
      defaultBranch: refs.defaultBranch,
      headOid: refs.headOid,
      branches: refs.branches,
      tags: refs.tags,
      refsHash: refs.refsHash,
      commits,
      truncated: truncated || timedOut,
      timedOut,
      originUrl: refs.originUrl,
    }
  } catch (e) {
    throw new GitReadError('corrupt', e instanceof Error ? e.name : 'unreadable repository')
  }
}
