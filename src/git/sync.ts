/**
 * Keeps `git-repos` and `git-commits` in step with the repos found under a folder source, and
 * links commits to files and versions. Local API only: nothing here opens a file or a network
 * connection itself (the git handle comes from src/storage, GitHub commits come from src/github).
 */
import type { Payload } from 'payload'

import type { WorktreeRefusal } from '../storage/types'
import { handleFor } from './handle'
import { GIT_WORKER_LIMITS, GitWorkerStopped, readRefsOffThread, readRepoOffThread, refsFingerprint, usesGitWorker } from './offload'
import type { GitStopReason, GitWorkerLimits } from './offload'
import { detectRepos } from './repo'
import { GitLinkChanged } from './task'
import { explicitRefs, GitReadError } from './scan'
import { GIT_JOB_TIMEOUT_MS } from './types'
import type { GitFsHandle, GitLimits, RepoLocation, ScannedCommit } from './types'

/**
 * The collections are registered by File IO and typed after `generate:types`; until then this
 * narrow view keeps the module compiling. Names and shapes follow src/collections/Git.ts.
 */
interface Loose {
  find(a: Record<string, unknown>): Promise<{ docs: Record<string, unknown>[]; totalDocs: number }>
  create(a: Record<string, unknown>): Promise<Record<string, unknown>>
  update(a: Record<string, unknown>): Promise<Record<string, unknown>>
  delete(a: Record<string, unknown>): Promise<unknown>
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
  /** Not read: unreadable ('corrupt'), stopped, or its worktree link refused. The rest of the source is unaffected. */
  error?: 'corrupt' | 'link-refused' | GitStopReason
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

/** What git-repos.scanFailure holds. */
export interface ScanFailure {
  reason: 'corrupt' | 'link-refused' | GitStopReason
  /** With 'link-refused': which check the link did not pass. */
  link?: WorktreeRefusal
  /** refsFingerprint of what was being read: '' without the worker. */
  key: string
  failures: number
}

/**
 * A read stopped this many times on the same refs is not tried again until they change (or a forced
 * sync). Once proves nothing: a computer that slept runs timers out too. A 'corrupt' answer costs
 * little and can be a repack caught halfway, so it is always tried again.
 */
const GIVE_UP_AFTER = 2

/** Records why a repo could not be read, listing it if it isn't yet. */
async function recordFailure(
  payload: Payload,
  existing: Record<string, unknown> | undefined,
  where: { sourceId: string; rootRelPath: string; linkedRepoKey?: string },
  reason: ScanFailure['reason'],
  key: string,
): Promise<string> {
  const before = existing?.scanFailure as ScanFailure | null | undefined
  const again = before && before.key === key && before.reason !== 'corrupt'
  const scanFailure: ScanFailure = { reason, key, failures: again ? before.failures + 1 : 1 }
  const doc = existing
    ? await loose(payload).update({ collection: 'git-repos', id: existing.id, data: { scanFailure } })
    : await loose(payload).create({ collection: 'git-repos', data: { ...where, scanFailure } })
  return String(doc.id)
}

const clearFailure = async (payload: Payload, row: Record<string, unknown>): Promise<void> => {
  if (row.scanFailure) await loose(payload).update({ collection: 'git-repos', id: row.id, data: { scanFailure: null } })
}

/**
 * A `.git` pointer that was not accepted: listed with the reason, as no repository. What an earlier
 * read took from its refs is dropped, refsHash too, so a repaired link is read afresh. The link is
 * checked again on every sync.
 */
async function recordRefusal(
  payload: Payload,
  existing: Record<string, unknown> | undefined,
  where: { sourceId: string; rootRelPath: string },
  link: WorktreeRefusal,
): Promise<string> {
  const before = existing?.scanFailure as ScanFailure | null | undefined
  // Nothing new to say: the row isn't rewritten on every check.
  if (existing && before?.reason === 'link-refused' && before.link === link) return String(existing.id)
  const scanFailure: ScanFailure = { reason: 'link-refused', link, key: '', failures: 1 }
  const data = { scanFailure, defaultBranch: null, headOid: null, branches: [], tags: [], originSuggestion: null, refsHash: null, lastScanAt: null, truncated: false }
  // When the link failed a check, the commits read through it go too, before the row says so: another
  // repository may be linked here next. 'missing' proves nothing (a drive unplugged, a locked file),
  // so they are kept. The GitHub poll cursor is dropped with them: the poller skipped what was stored
  // already, and must fetch it again.
  const forget = existing !== undefined && link !== 'missing'
  if (forget) await loose(payload).delete({ collection: 'git-commits', where: { and: [{ repo: { equals: existing.id } }, { source: { equals: 'local' } }] } })
  const doc = existing
    ? await loose(payload).update({ collection: 'git-repos', id: existing.id, data: forget ? { ...data, githubEtag: null, githubLastSha: null } : data })
    : await loose(payload).create({ collection: 'git-repos', data: { ...where, ...data } })
  return String(doc.id)
}

/** git-repos.linkedRepoKey of a repository whose git data is inside the added folder. */
const IN_FOLDER = 'in-folder'

/**
 * Whether a row holds another repository than the one now at its folder. A row from before
 * linkedRepoKey, or one never read, has none: only an in-folder repository could be read then, so
 * what such a row holds is forgotten when the folder now leads outside. lastScanAt says nothing
 * here: a refusal and a history cut short both leave it empty on a row that holds commits.
 */
async function holdsAnother(payload: Payload, row: Record<string, unknown>, key: string): Promise<boolean> {
  const stored = (row.linkedRepoKey as string | null | undefined) ?? null
  if (stored !== null) return stored !== key
  if (key === IN_FOLDER) return false
  if (row.lastScanAt || row.githubRepo) return true
  return (await loose(payload).find({ collection: 'git-commits', where: { repo: { equals: row.id } }, limit: 1, depth: 0 })).totalDocs > 0
}

/**
 * Another repository now sits behind this folder than the one the row was read from (a worktree
 * pointer moved): nothing of the old one stays, neither its commits nor the GitHub repository the
 * user confirmed for it.
 */
async function forgetRepo(payload: Payload, row: Record<string, unknown>, linkedRepoKey: string): Promise<Record<string, unknown>> {
  await loose(payload).delete({ collection: 'git-commits', where: { repo: { equals: row.id } } })
  const data = { linkedRepoKey, githubRepo: null, githubEtag: null, githubLastSha: null, scanFailure: null, defaultBranch: null, headOid: null, branches: [], tags: [], originSuggestion: null, refsHash: null, lastScanAt: null, truncated: false }
  return loose(payload).update({ collection: 'git-repos', id: row.id, data })
}

/** Scans one repo if its refs moved (or `force`). A corrupt repo is reported, not thrown. */
export async function syncRepo(
  payload: Payload,
  h: GitFsHandle,
  sourceId: string,
  loc: RepoLocation,
  opts: {
    force?: boolean
    limits?: Partial<GitLimits>
    outOfTime?: () => boolean
    keepOnTimeout?: boolean
    /** How long the history read may take before it returns what it has. */
    softTimeMs?: () => number
    /** The whole job's time limit, which the reader process's hard limit is set from. */
    jobTimeMs?: number
    worker?: Partial<GitWorkerLimits>
  } = {},
): Promise<SyncResult> {
  const worker = { ...GIT_WORKER_LIMITS, ...opts.worker }
  const found = await loose(payload).find({
    collection: 'git-repos',
    where: { and: [{ sourceId: { equals: sourceId } }, { rootRelPath: { equals: loc.rootRelPath } }] },
    limit: 1,
    depth: 0,
  })
  let existing: Record<string, unknown> | undefined = found.docs[0]
  const base = { rootRelPath: loc.rootRelPath }
  const unread = { ...base, scanned: false, newCommits: 0, truncated: false }
  const readWith = loc.linkRefused ? { refused: loc.linkRefused } : await handleFor(h, loc)
  if ('refused' in readWith) {
    const repoId = await recordRefusal(payload, existing, { sourceId, rootRelPath: loc.rootRelPath }, readWith.refused)
    return { ...unread, repoId, error: 'link-refused' }
  }
  h = readWith
  const linkedRepoKey = loc.repoKey ?? IN_FOLDER
  if (existing && (await holdsAnother(payload, existing, linkedRepoKey))) {
    existing = await forgetRepo(payload, existing, linkedRepoKey)
  }
  let key = ''
  if (usesGitWorker(h)) {
    try {
      key = await refsFingerprint(h, loc)
    } catch {
      // The ref files themselves can't be read (an oversized packed-refs, say): listed, with that said.
      const repoId = await recordFailure(payload, existing, { sourceId, rootRelPath: loc.rootRelPath, linkedRepoKey }, 'corrupt', '')
      return { ...unread, repoId, error: 'corrupt' }
    }
    const failed = existing?.scanFailure as ScanFailure | null | undefined
    if (!opts.force && failed && failed.key === key && failed.reason !== 'corrupt' && failed.failures >= GIVE_UP_AFTER) {
      return { ...unread, repoId: String(existing!.id), error: failed.reason }
    }
  }
  /** A stopped or unreadable repo is recorded; anything else (a broken worker, the database) is not its fault. */
  const failure = async (e: unknown, row: Record<string, unknown> | undefined): Promise<SyncResult> => {
    if (e instanceof GitLinkChanged) {
      const repoId = await recordRefusal(payload, row, { sourceId, rootRelPath: loc.rootRelPath }, 'missing')
      return { ...unread, repoId, error: 'link-refused' }
    }
    const reason = e instanceof GitWorkerStopped ? e.reason : e instanceof GitReadError ? 'corrupt' : null
    if (reason === null) throw e
    const repoId = await recordFailure(payload, row, { sourceId, rootRelPath: loc.rootRelPath, linkedRepoKey }, reason, key)
    return { ...unread, repoId, error: reason }
  }
  let refs
  try {
    refs = await readRefsOffThread(h, loc, worker)
  } catch (e) {
    return failure(e, existing)
  }
  if (existing && !opts.force && existing.refsHash === refs.refsHash) {
    await clearFailure(payload, existing)
    return { ...base, repoId: String(existing.id), scanned: false, newCommits: 0, truncated: Boolean(existing.truncated) }
  }
  // The repo is stored as soon as its refs are read, so it is listed while its history, which can
  // take minutes in a big project, is still being read. refsHash and lastScanAt are written only
  // after the commits are stored: a scan cut short is done again, never mistaken for a finished one.
  const shown = {
    linkedRepoKey,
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
    const softTimeMs = opts.softTimeMs?.() ?? GIT_JOB_TIMEOUT_MS
    snap = await readRepoOffThread(h, loc, { refs, known, limits: opts.limits, outOfTime: opts.outOfTime, softTimeMs, jobTimeMs: opts.jobTimeMs ?? GIT_JOB_TIMEOUT_MS }, worker)
  } catch (e) {
    return failure(e, doc)
  }
  const newCommits = await storeCommits(payload, repoId, sourceId, loc.rootRelPath, snap.commits, 'local')
  // A repo that only got what was left of the job is not marked as read: the next job gives it a full one.
  if (snap.timedOut && opts.keepOnTimeout === false) {
    await clearFailure(payload, doc)
    return { ...base, repoId, scanned: true, newCommits, truncated: true, timedOut: true }
  }
  await loose(payload).update({
    collection: 'git-repos',
    id: doc.id,
    // What the history was read from: if refs moved meanwhile, the next check sees a difference.
    // Stored after a time-out too, so a repo too big for one job isn't read again until its refs move.
    data: { headOid: snap.headOid, branches: snap.branches, tags: snap.tags, refsHash: snap.refsHash, truncated: snap.truncated, lastScanAt: now(), scanFailure: null },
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
  opts: { force?: boolean; limits?: Partial<GitLimits>; timeoutMs?: number; now?: () => number; worker?: Partial<GitWorkerLimits> } = {},
): Promise<SyncResult[]> {
  const now = opts.now ?? Date.now
  const jobTimeMs = opts.timeoutMs ?? GIT_JOB_TIMEOUT_MS
  const deadline = now() + jobTimeMs
  const outOfTime = () => now() >= deadline
  const results: SyncResult[] = []
  for (const loc of await detectRepos(h)) {
    // A repo not started in time is left as it is (nothing recorded), so a later job reads it. The
    // first one always starts; one already read costs a refs read, so later jobs get further.
    if (results.length && outOfTime()) break
    // Only a repo that had (nearly) the whole job to itself is given up on when time runs out: the
    // first one, or one that starts with most of the time left (those before it cost little).
    const keepOnTimeout = results.length === 0 || deadline - now() >= 0.8 * jobTimeMs
    const softTimeMs = () => deadline - now()
    results.push(await syncRepo(payload, h, sourceId, loc, { force: opts.force, limits: opts.limits, outOfTime, keepOnTimeout, softTimeMs, jobTimeMs: opts.timeoutMs, worker: opts.worker }))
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
  const add = (vid: string, c: Record<string, unknown>, via: VersionCommitLink['via']) => {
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
