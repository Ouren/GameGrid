/**
 * Keeps `git-repos` and `git-commits` in step with the repos found under a folder source, and
 * links commits to files and versions. Local API only: nothing here opens a file or a network
 * connection itself (the git handle comes from src/storage, GitHub commits come from src/github).
 */
import type { Payload } from 'payload'

import { detectRepos } from './repo'
import { readRefs, readRepo } from './scan'
import { explicitRefs } from './scan'
import { GIT_JOB_TIMEOUT_MS } from './types'
import type { GitFsHandle, GitLimits, RepoLocation, ScannedCommit } from './types'

/**
 * The collections are registered by File IO and typed after `generate:types`; until then this
 * narrow view keeps the module compiling. Names and shapes follow src/collections/Git.ts.
 */
interface Loose {
  find(a: Record<string, unknown>): Promise<{ docs: Record<string, any>[]; totalDocs: number }>
  create(a: Record<string, unknown>): Promise<Record<string, any>>
  update(a: Record<string, unknown>): Promise<Record<string, any>>
}
const loose = (p: Payload): Loose => p as unknown as Loose

const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))
const joinRel = (base: string, rel: string): string => (base ? `${base}/${rel}` : rel)
const now = () => new Date().toISOString()
/** SQLite ids are numbers; a relationship value must match. */
export const idValue = (id: string): string | number => (/^\d+$/.test(id) ? Number(id) : id)

/** Ids of `files` records for these source-relative paths. */
export async function fileIdsForPaths(payload: Payload, sourceId: string, relPaths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const part of chunks([...new Set(relPaths)], 400)) {
    const res = await loose(payload).find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: sourceId } }, { relPath: { in: part } }] },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const d of res.docs) out.set(String(d.relPath), String(d.id))
  }
  return out
}

export interface SyncResult {
  repoId: string
  rootRelPath: string
  scanned: boolean
  newCommits: number
  truncated: boolean
  /** The repo could not be read; the rest of the source is unaffected. */
  error?: 'corrupt'
  /** The job's time limit passed: the history read so far is kept. */
  timedOut?: boolean
}

async function storeCommits(
  payload: Payload,
  repoId: string,
  sourceId: string,
  rootRelPath: string,
  commits: ScannedCommit[],
  source: 'local' | 'github',
): Promise<number> {
  const all = commits.flatMap((c) => c.changedPaths.map((p) => joinRel(rootRelPath, p)))
  const ids = await fileIdsForPaths(payload, sourceId, all)
  let created = 0
  const have = await knownOids(payload, repoId)
  for (const c of commits) {
    if (have.has(c.oid)) continue // stored already (for example from the other source)
    const linkedFiles = [...new Set(c.changedPaths.map((p) => ids.get(joinRel(rootRelPath, p))).filter((x): x is string => !!x))]
    await loose(payload).create({
      collection: 'git-commits',
      data: {
        repo: idValue(repoId),
        oid: c.oid,
        message: c.message,
        authorName: c.authorName,
        authoredAt: c.authoredAt,
        parents: c.parents,
        changedPaths: c.changedPaths,
        linkedFiles,
        explicitRefs: c.explicitRefs,
        source,
      },
    })
    created++
    have.add(c.oid)
  }
  return created
}

async function knownOids(payload: Payload, repoId: string): Promise<Set<string>> {
  const res = await loose(payload).find({
    collection: 'git-commits',
    where: { repo: { equals: repoId } },
    limit: 0,
    pagination: false,
    depth: 0,
    select: { oid: true },
  })
  return new Set(res.docs.map((d) => String(d.oid)))
}

/** Scans one repo if its refs moved (or `force`). A corrupt repo is reported, not thrown. */
export async function syncRepo(
  payload: Payload,
  h: GitFsHandle,
  sourceId: string,
  loc: RepoLocation,
  opts: { force?: boolean; limits?: Partial<GitLimits>; outOfTime?: () => boolean; keepOnTimeout?: boolean } = {},
): Promise<SyncResult> {
  const found = await loose(payload).find({
    collection: 'git-repos',
    where: { and: [{ sourceId: { equals: sourceId } }, { rootRelPath: { equals: loc.rootRelPath } }] },
    limit: 1,
    depth: 0,
  })
  const existing = found.docs[0]
  const base = { rootRelPath: loc.rootRelPath }
  let refs
  try {
    refs = await readRefs(h, loc)
  } catch {
    return { ...base, repoId: existing ? String(existing.id) : '', scanned: false, newCommits: 0, truncated: false, error: 'corrupt' }
  }
  if (existing && !opts.force && existing.refsHash === refs.refsHash) {
    return { ...base, repoId: String(existing.id), scanned: false, newCommits: 0, truncated: Boolean(existing.truncated) }
  }
  // The repo is stored as soon as its refs are read, so it is listed while its history, which can
  // take minutes in a big project, is still being read. refsHash and lastScanAt are written only
  // after the commits are stored: a scan cut short is done again, never mistaken for a finished one.
  const shown = {
    sourceId,
    rootRelPath: loc.rootRelPath,
    // A name read from the repository's own files: one too long to be real is not stored.
    defaultBranch: refs.defaultBranch !== null && refs.defaultBranch.length <= 1024 ? refs.defaultBranch : null,
    headOid: refs.headOid,
    branches: refs.branches,
    tags: refs.tags,
    originSuggestion: refs.originUrl ? parseGithubRemote(refs.originUrl) : null,
  }
  const doc = existing
    ? await loose(payload).update({ collection: 'git-repos', id: existing.id, data: shown })
    : await loose(payload).create({ collection: 'git-repos', data: shown })
  const repoId = String(doc.id)
  let snap
  try {
    const known = existing ? await knownOids(payload, String(existing.id)) : new Set<string>()
    snap = await readRepo(h, loc, { known, limits: opts.limits, outOfTime: opts.outOfTime, refs })
  } catch {
    return { ...base, repoId, scanned: false, newCommits: 0, truncated: false, error: 'corrupt' }
  }
  const newCommits = await storeCommits(payload, repoId, sourceId, loc.rootRelPath, snap.commits, 'local')
  // A repo that only got what was left of the job is not marked as read: the next job gives it a full one.
  if (snap.timedOut && opts.keepOnTimeout === false) {
    return { ...base, repoId, scanned: true, newCommits, truncated: true, timedOut: true }
  }
  await loose(payload).update({
    collection: 'git-repos',
    id: doc.id,
    // What the history was read from: if refs moved meanwhile, the next check sees a difference.
    // Stored after a time-out too, so a repo too big for one job isn't read again until its refs move.
    data: { headOid: snap.headOid, branches: snap.branches, tags: snap.tags, refsHash: snap.refsHash, truncated: snap.truncated, lastScanAt: now() },
  })
  return { ...base, repoId, scanned: true, newCommits, truncated: snap.truncated, ...(snap.timedOut ? { timedOut: true } : {}) }
}

/**
 * Finds the repos under a source and syncs each. Call it after each indexer `reconciled` event:
 * a repo whose refs haven't moved costs one refs read.
 */
export async function syncSource(
  payload: Payload,
  h: GitFsHandle,
  sourceId: string,
  opts: { force?: boolean; limits?: Partial<GitLimits>; timeoutMs?: number; now?: () => number } = {},
): Promise<SyncResult[]> {
  const now = opts.now ?? Date.now
  const deadline = now() + (opts.timeoutMs ?? GIT_JOB_TIMEOUT_MS)
  const outOfTime = () => now() >= deadline
  const results: SyncResult[] = []
  for (const loc of await detectRepos(h)) {
    // A repo not started in time is left as it is (nothing recorded), so a later job reads it. The
    // first one always starts; one already read costs a refs read, so later jobs get further.
    if (results.length && outOfTime()) break
    // Only a repo that had (nearly) the whole job to itself is given up on when time runs out.
    const keepOnTimeout = !results.some((r) => r.scanned)
    results.push(await syncRepo(payload, h, sourceId, loc, { force: opts.force, limits: opts.limits, outOfTime, keepOnTimeout }))
  }
  return results
}

/**
 * "owner/name" from a GitHub remote URL (https, ssh or scp style), else null. Only github.com is
 * matched. The result is a suggestion shown to the user; nothing links automatically.
 */
export function parseGithubRemote(url: string): string | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    )
  // GitHub's names are far shorter: a longer one is not a GitHub repo (and would not fit its field).
  return m && m[1].length <= 100 && m[2].length <= 100 ? `${m[1]}/${m[2]}` : null
}

/** Records the user's confirmed GitHub repo for a local repo. Pass null to unlink. */
export async function linkGithubRepo(payload: Payload, repoId: string, githubRepo: string | null): Promise<void> {
  if (githubRepo !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(githubRepo)) throw new Error('not an owner/name')
  await loose(payload).update({ collection: 'git-repos', id: repoId, data: { githubRepo, githubEtag: null, githubLastSha: null } })
}

export interface VersionCommitLink {
  oid: string
  authoredAt: string
  /** First line of the message. */
  subject: string
  authorName: string
  via: 'files' | 'explicit'
}

/**
 * For one repo: which commits touched the files of which versions, plus "GG-<version id>" mentions
 * in messages. Computed from stored data each time, so it never goes stale. Result is keyed by
 * version id, newest commit first.
 */
export async function linkCommitsToVersions(payload: Payload, repoId: string): Promise<Record<string, VersionCommitLink[]>> {
  const repo = (await loose(payload).find({ collection: 'git-repos', where: { id: { equals: repoId } }, limit: 1, depth: 0 })).docs[0]
  if (!repo) return {}
  const sourceId = String(repo.sourceId)
  const rootRel = String(repo.rootRelPath ?? '')

  const versions = await loose(payload).find({ collection: 'versions', limit: 0, pagination: false, depth: 0 })
  const versionIds = new Set(versions.docs.map((v) => String(v.id)))
  const fileToVersions = new Map<string, string[]>()
  const fileIds = [...new Set(versions.docs.flatMap((v) => ((v.files as unknown[]) ?? []).map(String)))]
  const idToPath = new Map<string, string>()
  for (const part of chunks(fileIds, 400)) {
    const res = await loose(payload).find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: sourceId } }, { id: { in: part } }] },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    for (const f of res.docs) idToPath.set(String(f.id), String(f.relPath))
  }
  for (const v of versions.docs) {
    for (const fid of ((v.files as unknown[]) ?? []).map(String)) {
      const p = idToPath.get(fid)
      if (p) fileToVersions.set(p, [...(fileToVersions.get(p) ?? []), String(v.id)])
    }
  }

  const out: Record<string, VersionCommitLink[]> = {}
  const add = (vid: string, c: Record<string, any>, via: VersionCommitLink['via']) => {
    const list = (out[vid] ??= [])
    if (list.some((x) => x.oid === c.oid)) return
    list.push({
      oid: String(c.oid),
      authoredAt: String(c.authoredAt ?? ''),
      subject: String(c.message ?? '').split('\n', 1)[0],
      authorName: String(c.authorName ?? ''),
      via,
    })
  }
  for (let page = 1; ; page++) {
    const res = await loose(payload).find({
      collection: 'git-commits',
      where: { repo: { equals: repoId } },
      sort: '-authoredAt',
      limit: 500,
      page,
      depth: 0,
    })
    for (const c of res.docs) {
      for (const p of (c.changedPaths as string[]) ?? []) {
        for (const vid of fileToVersions.get(joinRel(rootRel, p)) ?? []) add(vid, c, 'files')
      }
      for (const ref of ((c.explicitRefs as string[]) ?? explicitRefs(String(c.message ?? '')))) {
        if (!ref.startsWith('GG-')) continue // GGT- names a task, not a version
        const vid = ref.slice(3)
        if (versionIds.has(vid)) add(vid, c, 'explicit')
      }
    }
    if (page * 500 >= res.totalDocs) break
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.authoredAt.localeCompare(a.authoredAt))
  return out
}

export { storeCommits as storeCommitsForRepo }
