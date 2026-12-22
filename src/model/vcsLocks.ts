/**
 * Unified server-side VCS lock resolver, cache, and parser re-exports (Git LFS, Perforce, Unity VCS).
 * Zero `node:fs` or `child_process` imports; delegates disk/CLI probing and parsing to
 * `src/storage/vcsLocks.ts`. Client UI should import types/labels from `@/model/vcsLockTypes`.
 */
import type { Payload } from 'payload'

import {
  cleanVcsText,
  normalizeLockRelPath,
  parseGitLfsLocks,
  parsePerforceZtagOpened,
  parsePlasticLocks,
  scanSourceVcsLocks,
  type VcsCommandRunner,
} from '../storage/vcsLocks'
import { toStorageSource } from './folderSources'
import { chunked } from './tx'
import {
  VCS_PROVIDER_LABELS,
  type VcsLockEntry,
  type VcsLockProvider,
  type VcsLocksSnapshot,
  type VcsProviderStatus,
} from './vcsLockTypes'

export {
  cleanVcsText,
  normalizeLockRelPath,
  parseGitLfsLocks,
  parsePerforceZtagOpened,
  parsePlasticLocks,
  VCS_PROVIDER_LABELS,
  type VcsCommandRunner,
  type VcsLockEntry,
  type VcsLockProvider,
  type VcsLocksSnapshot,
  type VcsProviderStatus,
}

export const VCS_LOCKS_TTL_MS = 20_000
export const VCS_EMPTY_TTL_MS = 60_000

/** Case-insensitive lookup key joining `sourceId` and root-relative path. */
export function lockLookupKey(sourceId: string, relPath: string): string {
  return `${sourceId}:${relPath.replace(/\\/g, '/').toLowerCase()}`
}

/**
 * Indexes lock entries by `lockLookupKey(sourceId, relPath)`.
 * When multiple locks exist on one file, prefers another teammate's lock (`isMine === false`)
 * over the user's own, and exclusive locks over shared checkouts.
 */
export function indexVcsLocks(locks: readonly VcsLockEntry[]): Map<string, VcsLockEntry> {
  const rank = (e: VcsLockEntry): number => {
    let score = 0
    if (e.isMine === false) score += 4
    else if (e.isMine === undefined) score += 2
    if (e.exclusive) score += 1
    return score
  }
  const map = new Map<string, VcsLockEntry>()
  for (const entry of locks) {
    const k = lockLookupKey(entry.sourceId, entry.relPath)
    const prev = map.get(k)
    if (!prev || rank(entry) > rank(prev)) {
      map.set(k, entry)
    }
  }
  return map
}

interface SourceScanCacheEntry {
  at: number
  locks: VcsLockEntry[]
  providers: VcsProviderStatus[]
  indexed: Map<string, VcsLockEntry>
}

export interface VcsLockResolver {
  getProjectVcsLocks(
    payload: Payload,
    projectId: number | string,
    opts?: { refresh?: boolean; runCmd?: VcsCommandRunner },
  ): Promise<VcsLocksSnapshot>
  getLocksForFiles(
    payload: Payload,
    files: readonly { id: number; sourceId: string; relPath: string }[],
    opts?: { runCmd?: VcsCommandRunner },
  ): Promise<Map<number, VcsLockEntry>>
  clearCache(): void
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

/**
 * Creates a VCS lock resolver with its own TTL cache and singleflight inflight map.
 * Injecting `runCmd` / `now` / `ttlMs` keeps caching and inflight deduplication fully active under test.
 */
export function createVcsLockResolver(config?: {
  runCmd?: VcsCommandRunner
  now?: () => number
  ttlMs?: number
}): VcsLockResolver {
  const now = config?.now ?? Date.now
  const ttlMs = config?.ttlMs ?? VCS_LOCKS_TTL_MS
  const emptyTtlMs = config?.ttlMs ?? VCS_EMPTY_TTL_MS
  const defaultRunCmd = config?.runCmd
  const bySource = new Map<string, SourceScanCacheEntry>()
  const inflight = new Map<string, Promise<SourceScanCacheEntry>>()
  const sourceSeq = new Map<string, number>()
  let generation = 0

  const isFresh = (entry: SourceScanCacheEntry | undefined): entry is SourceScanCacheEntry => {
    if (!entry) return false
    const ttl = entry.providers.length === 0 ? emptyTtlMs : ttlMs
    return now() - entry.at < ttl
  }

  async function scanSourceCached(
    payload: Payload,
    sourceDoc: Parameters<typeof toStorageSource>[0],
    opts?: { refresh?: boolean; runCmd?: VcsCommandRunner; gitSubRoots?: readonly string[] },
  ): Promise<SourceScanCacheEntry> {
    const source = toStorageSource(sourceDoc)
    const perCallOverride = Boolean(opts?.runCmd && opts.runCmd !== defaultRunCmd)
    const bypassCache = Boolean(opts?.refresh || perCallOverride)
    const runner = opts?.runCmd ?? defaultRunCmd

    if (!bypassCache) {
      const cached = bySource.get(source.id)
      if (isFresh(cached)) return cached
      const existing = inflight.get(source.id)
      if (existing) return existing
    }

    const myGen = generation
    const mySeq = (sourceSeq.get(source.id) ?? 0) + 1
    if (!perCallOverride) sourceSeq.set(source.id, mySeq)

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
        ...(runner ? { runCmd: runner } : {}),
      })
      const entry: SourceScanCacheEntry = {
        at: now(),
        locks: result.locks,
        providers: result.providers,
        indexed: indexVcsLocks(result.locks),
      }
      if (!perCallOverride && myGen === generation && sourceSeq.get(source.id) === mySeq) {
        bySource.set(source.id, entry)
      }
      return entry
    }

    const p: Promise<SourceScanCacheEntry> = run().finally(() => {
      if (!perCallOverride && inflight.get(source.id) === p) inflight.delete(source.id)
    })
    if (!perCallOverride) inflight.set(source.id, p)
    return p
  }

  return {
    clearCache() {
      generation += 1
      bySource.clear()
      inflight.clear()
      sourceSeq.clear()
    },

    async getProjectVcsLocks(payload, projectId, opts) {
      const pid = Number(projectId)
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        return { checkedAt: new Date(now()).toISOString(), locks: [], providers: [] }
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
        return { checkedAt: new Date(now()).toISOString(), locks: [], providers: [] }
      }

      const scans = await Promise.all(
        sources.docs.map((doc) => scanSourceCached(payload, doc, { refresh: opts?.refresh, runCmd: opts?.runCmd })),
      )
      const rawLocks = scans.flatMap((s) => s.locks)
      const providers = scans.flatMap((s) => s.providers)
      const locks = await resolveLockFileIds(payload, rawLocks)

      return {
        checkedAt: new Date(now()).toISOString(),
        locks,
        providers,
      }
    },

    async getLocksForFiles(payload, files, opts) {
      const out = new Map<number, VcsLockEntry>()
      if (!files.length) return out

      const sourceIds = [...new Set(files.map((f) => String(f.sourceId)).filter((id) => /^\d+$/.test(id)))]
      if (!sourceIds.length) return out

      const perCallOverride = Boolean(opts?.runCmd && opts.runCmd !== defaultRunCmd)
      const scansBySource = new Map<string, SourceScanCacheEntry>()
      const missingIds: string[] = []
      const inflightIds: string[] = []
      for (const sid of sourceIds) {
        if (perCallOverride) {
          missingIds.push(sid)
          continue
        }
        const cached = bySource.get(sid)
        if (isFresh(cached)) scansBySource.set(sid, cached)
        else if (inflight.has(sid)) inflightIds.push(sid)
        else missingIds.push(sid)
      }

      if (inflightIds.length) {
        await Promise.all(
          inflightIds.map(async (sid) => {
            const p = inflight.get(sid)
            if (p) scansBySource.set(sid, await p)
          }),
        )
      }

      if (missingIds.length) {
        const sourceDocs = await payload.find({
          collection: 'folder-sources',
          where: { id: { in: missingIds.map(Number) } },
          limit: 0,
          pagination: false,
          depth: 0,
        })
        await Promise.all(
          sourceDocs.docs.map(async (doc) => {
            const entry = await scanSourceCached(payload, doc, { runCmd: opts?.runCmd })
            scansBySource.set(String(doc.id), entry)
          }),
        )
      }

      for (const f of files) {
        const scan = scansBySource.get(String(f.sourceId))
        if (!scan || scan.indexed.size === 0) continue
        const match = scan.indexed.get(lockLookupKey(String(f.sourceId), f.relPath))
        if (match) {
          out.set(Number(f.id), { ...match, fileId: Number(f.id) })
        }
      }
      return out
    },
  }
}

const G = globalThis as unknown as { __ggDefaultVcsLockResolver?: VcsLockResolver }
function defaultResolver(): VcsLockResolver {
  return (G.__ggDefaultVcsLockResolver ??= createVcsLockResolver())
}

export function clearVcsLocksCache(): void {
  defaultResolver().clearCache()
}

export function getProjectVcsLocks(
  payload: Payload,
  projectId: number | string,
  opts?: { refresh?: boolean; runCmd?: VcsCommandRunner },
): Promise<VcsLocksSnapshot> {
  return defaultResolver().getProjectVcsLocks(payload, projectId, opts)
}

export function getLocksForFiles(
  payload: Payload,
  files: readonly { id: number; sourceId: string; relPath: string }[],
  opts?: { runCmd?: VcsCommandRunner },
): Promise<Map<number, VcsLockEntry>> {
  return defaultResolver().getLocksForFiles(payload, files, opts)
}
