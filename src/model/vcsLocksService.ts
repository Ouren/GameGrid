/**
 * Cached, DB-resolved service for binary VCS locks across folder sources (Git LFS, Perforce, Unity VCS).
 * Zero `node:fs` or `child_process` imports; delegates disk/CLI probes to `src/storage/vcsLocks.ts`.
 */
import type { Payload } from 'payload'

import { toStorageSource } from '../model/folderSources'
import { chunked } from '../model/tx'
import {
  indexVcsLocks,
  lockLookupKey,
  type VcsLockEntry,
  type VcsLocksSnapshot,
  type VcsProviderStatus,
} from '../model/vcsLocks'
import { scanSourceVcsLocks, type VcsCommandRunner } from '../storage/vcsLocks'

export const VCS_LOCKS_TTL_MS = 20_000

interface SourceScanCacheEntry {
  at: number
  locks: VcsLockEntry[]
  providers: VcsProviderStatus[]
}

interface VcsLocksCacheState {
  bySource: Map<string, SourceScanCacheEntry>
  inflight: Map<string, Promise<SourceScanCacheEntry>>
}

const G = globalThis as unknown as { __ggVcsLocksCache?: VcsLocksCacheState }
function cacheState(): VcsLocksCacheState {
  return (G.__ggVcsLocksCache ??= {
    bySource: new Map(),
    inflight: new Map(),
  })
}

export function clearVcsLocksCache(): void {
  const s = cacheState()
  s.bySource.clear()
  s.inflight.clear()
}

async function scanSourceCached(
  payload: Payload,
  sourceDoc: Parameters<typeof toStorageSource>[0],
  opts?: { refresh?: boolean; runCmd?: VcsCommandRunner; gitSubRoots?: readonly string[] },
): Promise<SourceScanCacheEntry> {
  const source = toStorageSource(sourceDoc)
  const bypassCache = Boolean(opts?.refresh || opts?.runCmd)
  const state = cacheState()

  if (!bypassCache) {
    const cached = state.bySource.get(source.id)
    if (cached && Date.now() - cached.at < VCS_LOCKS_TTL_MS) return cached
    const existing = state.inflight.get(source.id)
    if (existing) return existing
  }

  const run = async (): Promise<SourceScanCacheEntry> => {
    let subRoots = opts?.gitSubRoots
    if (!subRoots) {
      try {
        const repos = await payload.find({
          collection: 'git-repos',
          where: { sourceId: { equals: source.id } },
          select: { rootRelPath: true },
          limit: 50,
          pagination: false,
          depth: 0,
        })
        subRoots = repos.docs
          .map((r) => (typeof r.rootRelPath === 'string' ? r.rootRelPath : ''))
          .filter(Boolean)
      } catch {
        subRoots = []
      }
    }
    const result = await scanSourceVcsLocks(source, {
      gitSubRoots: subRoots,
      ...(opts?.runCmd ? { runCmd: opts.runCmd } : {}),
    })
    const entry: SourceScanCacheEntry = {
      at: Date.now(),
      locks: result.locks,
      providers: result.providers,
    }
    if (!opts?.runCmd) {
      state.bySource.set(source.id, entry)
    }
    return entry
  }

  const p = run().finally(() => {
    if (!bypassCache) state.inflight.delete(source.id)
  })
  if (!bypassCache) state.inflight.set(source.id, p)
  return p
}

async function resolveLockFileIds(payload: Payload, locks: VcsLockEntry[]): Promise<VcsLockEntry[]> {
  if (!locks.length) return locks
  const bySource = new Map<string, Set<string>>()
  for (const lock of locks) {
    let set = bySource.get(lock.sourceId)
    if (!set) {
      set = new Set()
      bySource.set(lock.sourceId, set)
    }
    set.add(lock.relPath)
  }

  const idMap = new Map<string, number>()
  for (const [sourceId, relPaths] of bySource) {
    for (const part of chunked([...relPaths], 200)) {
      const res = await payload.find({
        collection: 'files',
        where: {
          and: [{ sourceId: { equals: sourceId } }, { relPath: { in: part } }, { status: { equals: 'present' } }],
        },
        select: { relPath: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      for (const doc of res.docs) {
        idMap.set(lockLookupKey(sourceId, String(doc.relPath)), Number(doc.id))
      }
    }
  }

  return locks.map((l) => ({
    ...l,
    fileId: idMap.get(lockLookupKey(l.sourceId, l.relPath)) ?? null,
  }))
}

/** Returns all detected VCS lock providers and resolved locks for a project's folder sources. */
export async function getProjectVcsLocks(
  payload: Payload,
  projectId: number | string,
  opts?: { refresh?: boolean; runCmd?: VcsCommandRunner },
): Promise<VcsLocksSnapshot> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { checkedAt: new Date().toISOString(), locks: [], providers: [] }
  }

  const sources = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    sort: 'id',
    limit: 100,
    pagination: false,
    depth: 0,
  })
  if (!sources.docs.length) {
    return { checkedAt: new Date().toISOString(), locks: [], providers: [] }
  }

  const scans = await Promise.all(
    sources.docs.map((doc) => scanSourceCached(payload, doc, { refresh: opts?.refresh, runCmd: opts?.runCmd })),
  )
  const rawLocks = scans.flatMap((s) => s.locks)
  const providers = scans.flatMap((s) => s.providers)
  const locks = await resolveLockFileIds(payload, rawLocks)

  return {
    checkedAt: new Date().toISOString(),
    locks,
    providers,
  }
}

/**
 * Maps indexed file IDs to their primary active VCS lock entry (if any).
 * Returns an empty map fast when no sources carry VCS lock markers.
 */
export async function getLocksForFiles(
  payload: Payload,
  files: readonly { id: number; sourceId: string; relPath: string }[],
  opts?: { runCmd?: VcsCommandRunner },
): Promise<Map<number, VcsLockEntry>> {
  const out = new Map<number, VcsLockEntry>()
  if (!files.length) return out

  const sourceIds = [...new Set(files.map((f) => String(f.sourceId)).filter((id) => /^\d+$/.test(id)))]
  if (!sourceIds.length) return out

  const sourceDocs = await payload.find({
    collection: 'folder-sources',
    where: { id: { in: sourceIds.map(Number) } },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  if (!sourceDocs.docs.length) return out

  const scans = await Promise.all(sourceDocs.docs.map((doc) => scanSourceCached(payload, doc, { runCmd: opts?.runCmd })))
  const allLocks = scans.flatMap((s) => s.locks)
  if (!allLocks.length) return out

  const indexed = indexVcsLocks(allLocks)
  for (const f of files) {
    const match = indexed.get(lockLookupKey(String(f.sourceId), f.relPath))
    if (match) {
      out.set(Number(f.id), { ...match, fileId: Number(f.id) })
    }
  }
  return out
}
