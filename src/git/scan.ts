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

type Ctx = { fs: PromiseFsClient; dir: string; gitdir: string }
const ctxOf = (h: GitFsHandle, loc: RepoLocation): Ctx => ({ fs: h.fs as PromiseFsClient, dir: loc.workDir, gitdir: loc.commondir })

async function changedPaths(c: Ctx, oid: string, parent: string | null, cap: number): Promise<{ paths: string[]; truncated: boolean }> {
  const paths: string[] = []
  let truncated = false
  const add = (p: string) => {
    if (paths.length >= cap) truncated = true
    else paths.push(p)
  }
  if (parent === null) {
    await git.walk({
      ...c,
      trees: [git.TREE({ ref: oid })],
      map: async (p, [b]) => {
        if (truncated) return null
        if (p === '.') return undefined
        if ((await b?.type()) === 'blob') add(p)
        return undefined
      },
    })
  } else {
    await git.walk({
      ...c,
      trees: [git.TREE({ ref: parent }), git.TREE({ ref: oid })],
      map: async (p, [a, b]) => {
        if (truncated) return null
        if (p === '.') return undefined
        const [ao, bo] = [await a?.oid(), await b?.oid()]
        if (ao === bo) return null // same subtree or same file: nothing below changed
        const [at, bt] = [await a?.type(), await b?.type()]
        if (at === 'blob' || bt === 'blob') add(p) // added, removed, changed, or type swapped
        return undefined
      },
    })
  }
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
  opts: { known?: ReadonlySet<string>; limits?: Partial<GitLimits> } = {},
): Promise<RepoSnapshot> {
  const lim: GitLimits = { ...DEFAULT_GIT_LIMITS, ...opts.limits }
  const known = opts.known ?? new Set<string>()
  const c = ctxOf(h, loc)
  const refs = await readRefs(h, loc)
  try {
    const seen = new Set<string>()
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
      for (const entry of log) {
        if (seen.has(entry.oid)) continue
        seen.add(entry.oid)
        if (known.has(entry.oid)) continue
        const parents = entry.commit.parent
        let diff = { paths: [] as string[], truncated: false }
        try {
          diff = await changedPaths(c, entry.oid, parents[0] ?? null, lim.maxPathsPerCommit)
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
