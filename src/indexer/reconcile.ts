/**
 * Reconcile: make the `files` index match the disk (docs/areas/file-io.md §5-§7). This is the only
 * source of truth; watcher events merely cause it to run. It never touches the disk beyond what
 * the storage adapter allows (list, stat, hash).
 */
import type { Payload, PayloadRequest } from 'payload'

import { withTransactionSignal } from '../lib/singleWriter'
import { debugLog } from '../runtime/logs'
import type { File as FileRecord } from '../payload-types'
import { classify, identityKey, loadIgnoreMatcher, RootUnavailableError } from '../storage'
import type { FileStat, MountedRoot, RelPath } from '../storage'

export interface ReconcileReport {
  added: number
  changed: number
  removed: number
  moved: number
  restored: number
  errors: number
  /** True when the mass-delete guard stopped the run: nothing was written. */
  guarded: boolean
  durationMs: number
  /** Sorted, root-relative paths of folders or entries that could not be read (capped). */
  unreadableFolders?: string[]
  /** Total unique unreadable paths seen in this scan. */
  unreadableTotal?: number
}

/** One thing the indexer did to one file, for live updates. Paths are root-relative. */
export interface IndexerChange {
  type: 'added' | 'changed' | 'removed' | 'moved' | 'restored'
  fileId: string | number
  relPath: string
  fromPath?: string
}

export interface ScanProgress {
  /** Files (not folders) found so far in this scan. */
  filesSeen: number
  /** Files known from the last scan; null on a first scan. */
  filesTotal: number | null
}

export const BATCH_SIZE = 500
/** Most per-file decisions one scan writes to the debug log. */
export const DEBUG_DECISION_LINES = 100
export const HASH_CONCURRENCY = 4
/** Delete more than this share of a root's records and the run is refused. */
export const MASS_DELETE_RATIO = 0.5
/** Most unreadable folder paths kept on a ReconcileReport for UI display. */
export const UNREADABLE_REPORT_LIMIT = 50

type EventType = 'added' | 'changed' | 'moved' | 'removed' | 'restored'
type Data = Record<string, unknown>
type Op = { id?: FileRecord['id']; data: Data; event?: { type: EventType; fromPath?: string; toPath?: string } }

const nowIso = () => new Date().toISOString()
/** How an id was stored when it was read as a number, which rounds ids over 2^53. */
const roundedId = (fileId: string) => fileId.split(':').map((part) => String(Number(part))).join(':')
const sameFileId = (stored: string | null, now: string | null) =>
  stored === now || (stored !== null && now !== null && stored === roundedId(now))
const sameFingerprint = (rec: FileRecord, st: FileStat) =>
  rec.size === st.size && rec.mtimeMs === st.mtimeMs && sameFileId(rec.fileId ?? null, st.fileId ?? null)

function fieldsFor(st: FileStat) {
  const name = st.rel.slice(st.rel.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const c = classify(st.rel)
  return {
    relPath: st.rel,
    name,
    ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
    kind: st.kind === 'link' ? ('link' as const) : ('file' as const),
    class: c.class,
    assetType: c.assetType,
    size: st.size,
    mtimeMs: st.mtimeMs,
    fileId: st.fileId ?? null,
  }
}

async function inTransaction(payload: Payload, signal: AbortSignal | undefined, fn: (req: PayloadRequest) => Promise<void>): Promise<void> {
  const req = { payload } as unknown as PayloadRequest
  // A stopped scan must not stay queued for its turn to write.
  const txId = await withTransactionSignal(signal, async () => payload.db.beginTransaction())
  if (txId) req.transactionID = txId
  try {
    await fn(req)
    if (txId) await payload.db.commitTransaction(txId)
  } catch (e) {
    if (txId) await payload.db.rollbackTransaction(txId)
    throw e
  }
}

export async function loadRecords(payload: Payload, sourceId: string): Promise<FileRecord[]> {
  const out: FileRecord[] = []
  for (let page = 1; ; page++) {
    const r = await payload.find({
      collection: 'files',
      where: { sourceId: { equals: sourceId } },
      limit: 1000,
      page,
      depth: 0,
      pagination: true,
    })
    out.push(...r.docs)
    if (!r.hasNextPage) return out
  }
}

/** Marks every live record offline (the root is unreachable). Nothing is deleted. */
export async function markOffline(payload: Payload, sourceId: string): Promise<void> {
  await payload.update({
    collection: 'files',
    where: { and: [{ sourceId: { equals: sourceId } }, { status: { in: ['present', 'error'] } }] },
    data: { status: 'offline' },
  })
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      signal?.throwIfAborted()
      await fn(items[next++])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

interface Hashed {
  stat: FileStat
  checksum: string | null
  errorCode?: string
}

/** Hashes a file; if it changed while being read (half-written), reads again, up to 3 times. */
async function hashStable(root: MountedRoot, st: FileStat, signal?: AbortSignal): Promise<Hashed> {
  if (st.kind === 'link') return { stat: st, checksum: null }
  let cur = st
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const checksum = await root.hash(cur.rel, signal)
      const after = await root.stat(cur.rel)
      if (!after) return { stat: cur, checksum: null, errorCode: 'ENOENT' }
      if (after.size === cur.size && after.mtimeMs === cur.mtimeMs) return { stat: cur, checksum }
      cur = after
    } catch (e) {
      if (signal?.aborted) throw e
      return { stat: cur, checksum: null, errorCode: (e as NodeJS.ErrnoException).code ?? (e as Error).name ?? 'ERROR' }
    }
  }
  return { stat: cur, checksum: null, errorCode: 'UNSTABLE' }
}

export async function reconcileRoot(opts: {
  payload: Payload
  root: MountedRoot
  signal?: AbortSignal
  onProgress?: (p: ScanProgress) => void
  onChanges?: (changes: IndexerChange[]) => void
}): Promise<ReconcileReport> {
  const { payload, root, signal, onProgress, onChanges } = opts
  const started = Date.now()
  const sourceId = root.source.id
  const key = (rel: string) => identityKey(rel, root.caseSensitive)
  const report: ReconcileReport = { added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0, guarded: false, durationMs: 0 }

  // 1. The disk.
  const known = (await payload.count({ collection: 'files', where: { sourceId: { equals: sourceId } } })).totalDocs
  const filesTotal = known > 0 ? known : null
  let seen = 0
  onProgress?.({ filesSeen: 0, filesTotal })
  const isIgnored = await loadIgnoreMatcher(root)
  const disk = new Map<string, FileStat>()
  const unreadable: string[] = []
  /** One walk of the whole root into `disk`. */
  const listDisk = async (progress: boolean) => {
    disk.clear()
    unreadable.length = 0
    report.errors = 0
    seen = 0
    for await (const st of root.list({
      signal,
      exclude: isIgnored,
      onError: (rel) => {
        unreadable.push(rel)
        report.errors++
      },
    })) {
      if (st.kind === 'dir') continue
      disk.set(key(st.rel), st)
      if (++seen % 250 === 0 && progress) onProgress?.({ filesSeen: seen, filesTotal })
    }
  }
  await listDisk(true)
  onProgress?.({ filesSeen: seen, filesTotal })
  if (unreadable.includes('' as RelPath)) throw new RootUnavailableError(sourceId, 'the root folder cannot be read')
  // Files under a folder we could not read are left alone: they are unknown, not deleted.
  const underUnreadable = (rel: string) => unreadable.some((u) => rel === u || rel.startsWith(u + '/'))

  // 2. The index.
  const existing = new Map<string, FileRecord>()
  for (const r of await loadRecords(payload, sourceId)) existing.set(r.identityKey, r)

  // A walk takes time. A file or folder renamed during it can be missed under BOTH names, which
  // would record a removal now and a 'restored' later instead of one move. So when something the
  // index knows is missing, look once more: a rename that disturbed the first walk is over by now.
  const lacking = [...existing].some(([k, r]) => r.status !== 'missing' && !disk.has(k) && !underUnreadable(r.relPath))
  debugLog('reconcile', () => `source ${sourceId}: listed ${disk.size} files (${unreadable.length} unreadable), index has ${existing.size}`)
  if (lacking) {
    debugLog('reconcile', `source ${sourceId}: a known file is not in the listing; listing again`)
    await listDisk(false)
    if (unreadable.includes('' as RelPath)) throw new RootUnavailableError(sourceId, 'the root folder cannot be read')
  }
  const uniqueUnreadable = [...new Set(unreadable)].sort()
  report.unreadableTotal = uniqueUnreadable.length
  report.unreadableFolders = uniqueUnreadable.slice(0, UNREADABLE_REPORT_LIMIT)

  const stamp = nowIso()
  const ops: Op[] = []
  const pairs: { rec: FileRecord; st: FileStat }[] = []
  const toHash: { st: FileStat; rec: FileRecord }[] = []
  const adds: FileStat[] = []
  const vanished: FileRecord[] = []

  for (const [k, st] of disk) {
    const rec = existing.get(k)
    if (!rec) {
      adds.push(st)
    } else if (!sameFingerprint(rec, st) || (rec.checksum == null && st.kind === 'file') || rec.status === 'error') {
      toHash.push({ st, rec })
    } else {
      // Unchanged on disk: only bookkeeping (revive after missing/offline, a case-only rename, or
      // a newer classifier table).
      const data: Data = {}
      const c = classify(st.rel)
      if (rec.class !== c.class || rec.assetType !== c.assetType) {
        data.class = c.class
        data.assetType = c.assetType
      }
      // An index from before ids were exact: store the exact one. Not a change to the file.
      if ((rec.fileId ?? null) !== (st.fileId ?? null)) data.fileId = st.fileId ?? null
      let event: Op['event']
      if (rec.status !== 'present') {
        data.status = 'present'
        data.errorCode = null
        if (rec.status === 'missing') {
          event = { type: 'restored', toPath: st.rel }
          report.restored++
        }
      }
      if (rec.relPath !== st.rel) {
        Object.assign(data, fieldsFor(st))
        event = { type: 'moved', fromPath: rec.relPath, toPath: st.rel }
        report.moved++
      }
      if (Object.keys(data).length) ops.push({ id: rec.id, data: { ...data, lastSeenAt: stamp }, event })
    }
  }
  for (const [k, rec] of existing) {
    if (!disk.has(k) && !underUnreadable(rec.relPath)) vanished.push(rec)
  }

  // 3. Moves, step one: same file identity and size, exactly one candidate on each side.
  const matchUnique = (
    left: FileRecord[],
    right: FileStat[],
    keyL: (r: FileRecord) => string | null,
    keyR: (s: FileStat) => string | null,
  ) => {
    const l = new Map<string, FileRecord[]>()
    const r = new Map<string, FileStat[]>()
    for (const x of left) {
      const k = keyL(x)
      if (k) (l.get(k) ?? l.set(k, []).get(k)!).push(x)
    }
    for (const x of right) {
      const k = keyR(x)
      if (k) (r.get(k) ?? r.set(k, []).get(k)!).push(x)
    }
    const out: { rec: FileRecord; st: FileStat }[] = []
    for (const [k, ls] of l) {
      const rs = r.get(k)
      if (ls.length === 1 && rs?.length === 1) out.push({ rec: ls[0], st: rs[0] })
    }
    return out
  }
  const take = (matches: { rec: FileRecord; st: FileStat }[]) => {
    const recs = new Set(matches.map((m) => m.rec))
    const sts = new Set(matches.map((m) => m.st))
    for (let i = vanished.length - 1; i >= 0; i--) if (recs.has(vanished[i])) vanished.splice(i, 1)
    for (let i = adds.length - 1; i >= 0; i--) if (sts.has(adds[i])) adds.splice(i, 1)
    pairs.push(...matches)
  }
  // A rename or move keeps the file's identity AND its modified time. File identities can be reused
  // by the OS for a brand-new file right after a delete, so identity and size alone are not proof:
  // a fresh copy has a new modified time and must not inherit a deleted original's record.
  const idKey = (fileId: string | null | undefined, size: number, mtimeMs: number) => (fileId ? `${fileId}|${size}|${mtimeMs}` : null)
  take(matchUnique(vanished, adds, (r) => idKey(r.fileId, r.size, r.mtimeMs), (s) => idKey(s.fileId, s.size, s.mtimeMs)))
  // Then what is left against ids stored rounded, for a file moved before the first scan that stores
  // its exact id. Still one candidate on each side: two ids that round alike stay unmatched here.
  take(matchUnique(vanished, adds, (r) => idKey(r.fileId, r.size, r.mtimeMs), (s) => idKey(s.fileId && roundedId(s.fileId), s.size, s.mtimeMs)))

  // 4. Hash what is new or changed, plus files moved by identity whose content may have changed.
  const hashed = new Map<FileStat, Hashed>()
  const jobs = [...toHash.map((j) => j.st), ...adds, ...pairs.filter((p) => p.rec.mtimeMs !== p.st.mtimeMs).map((p) => p.st)]
  await pool(jobs, HASH_CONCURRENCY, async (st) => void hashed.set(st, await hashStable(root, st, signal)), signal)

  // 5. Moves, step two: a checksum that is unique on both sides. Duplicates are never guessed.
  take(
    matchUnique(
      vanished.filter((r) => r.kind === 'file'),
      adds.filter((s) => hashed.get(s)?.checksum),
      (r) => r.checksum ?? null,
      (s) => hashed.get(s)?.checksum ?? null,
    ),
  )

  // 6. Mass-delete guard: change nothing and say so.
  const live = [...existing.values()].filter((r) => r.status !== 'missing').length
  const goneNow = vanished.filter((r) => r.status !== 'missing')
  if (live > 0 && goneNow.length > live * MASS_DELETE_RATIO) {
    debugLog('reconcile', `source ${sourceId}: refused: ${goneNow.length} of ${live} files are gone (mass-delete guard); nothing written`)
    return { ...report, added: 0, changed: 0, removed: 0, moved: 0, restored: 0, guarded: true, durationMs: Date.now() - started }
  }

  // 7. Turn the diff into writes.
  const recordData = (h: Hashed, base: Data = {}): Data => ({
    ...fieldsFor(h.stat),
    ...base,
    checksum: h.checksum,
    status: h.errorCode ? 'error' : 'present',
    errorCode: h.errorCode ?? null,
    lastSeenAt: stamp,
    ...(h.checksum ? { lastHashedAt: stamp } : {}),
  })
  for (const { st, rec } of toHash) {
    const h = hashed.get(st)!
    if (h.errorCode) report.errors++
    const wasMissing = rec.status === 'missing'
    ops.push({ id: rec.id, data: recordData(h), event: { type: wasMissing ? 'restored' : 'changed', toPath: h.stat.rel } })
    if (wasMissing) report.restored++
    else report.changed++
  }
  for (const st of adds) {
    const h = hashed.get(st)!
    if (h.errorCode) report.errors++
    ops.push({ data: recordData(h, { sourceId, identityKey: key(st.rel), firstSeenAt: stamp }), event: { type: 'added', toPath: st.rel } })
    report.added++
  }
  for (const { rec, st } of pairs) {
    const h = hashed.get(st) ?? { stat: st, checksum: rec.checksum ?? null }
    const wasMissing = rec.status === 'missing'
    ops.push({
      id: rec.id,
      data: recordData(h, { identityKey: key(st.rel) }),
      event: { type: wasMissing ? 'restored' : 'moved', fromPath: rec.relPath, toPath: st.rel },
    })
    if (wasMissing) report.restored++
    else report.moved++
  }
  for (const rec of goneNow) {
    ops.push({ id: rec.id, data: { status: 'missing', lastSeenAt: stamp }, event: { type: 'removed', fromPath: rec.relPath } })
    report.removed++
  }

  // 8. Write in batches of about 500 rows, each in one transaction.
  const changes: IndexerChange[] = []
  const before = new Map([...existing.values()].map((r) => [r.id, r]))
  for (let i = 0; i < ops.length; i += BATCH_SIZE) {
    // The database calls are synchronous underneath: let waiting requests and writers in between batches.
    if (i > 0) await new Promise<void>((resolve) => setImmediate(resolve))
    signal?.throwIfAborted()
    const batch = ops.slice(i, i + BATCH_SIZE)
    await inTransaction(payload, signal, async (req) => {
      for (const op of batch) {
        const rec =
          op.id !== undefined
            ? await payload.update({ collection: 'files', id: op.id, data: op.data, req, depth: 0 })
            : await payload.create({ collection: 'files', data: op.data as never, req, depth: 0 })
        if (!op.event) continue
        changes.push({
          type: op.event.type,
          fileId: rec.id,
          relPath: op.event.toPath ?? op.event.fromPath ?? '',
          ...(op.event.type === 'moved' && op.event.fromPath ? { fromPath: op.event.fromPath } : {}),
        })
        const prev = op.id !== undefined ? before.get(op.id) : undefined
        const gone = op.event.type === 'removed'
        await payload.create({
          collection: 'file-events',
          data: {
            fileRecordId: String(rec.id),
            sourceId: String(sourceId),
            type: op.event.type,
            fromPath: op.event.fromPath,
            toPath: op.event.toPath,
            at: stamp,
            prevSize: prev?.size,
            prevChecksum: prev?.checksum,
            size: gone ? null : rec.size,
            checksum: gone ? null : rec.checksum,
          },
          req,
          depth: 0,
        })
      }
    })
  }

  // One line per decision, up to a limit: a first scan must not flood the log. Paths are
  // root-relative, and quoted so that a strange file name cannot forge a log line.
  for (const c of changes.slice(0, DEBUG_DECISION_LINES)) {
    debugLog('reconcile', () => `source ${sourceId}: ${c.type} ${JSON.stringify(c.relPath)}${c.fromPath ? ` from ${JSON.stringify(c.fromPath)}` : ''}`)
  }
  if (changes.length > DEBUG_DECISION_LINES) debugLog('reconcile', `source ${sourceId}: and ${changes.length - DEBUG_DECISION_LINES} more`)
  if (changes.length) onChanges?.(changes)
  report.durationMs = Date.now() - started
  return report
}
