import { applyDerivedTags } from '@/model/tags'
import { deleteForAnalyzer, deleteForFile, REFERENCE_LIMITS, replaceKeys, replaceReferences, resolveKeysOf, resolveReferencesOf, resolveWaitingOn, validateKeys } from '@/model/references'
import { isCodeFile } from '@/lib/codeFiles'

import type { Where } from 'payload'

import { UnjudgedFileError, type AnalysisDeps, type Analyzer, type FileDoc, type RunReport } from './types'

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 2000)

/** Cache keys are paths; keep only hex so a odd checksum format can never form a bad key. */
const checksumHex = (checksum: string): string => checksum.replace(/^[a-z0-9]+:/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase()

const asId = (id: string | number): string | number => (typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id)

// ------------------------------------------------------------------ thumbnail keys
// A key comes from the checksum, so rows share it: byte-identical files, and any two analyzers of one
// file. Storing a thumbnail (the file, then the row that refers to it) and releasing one (the lookup
// for references, then the delete) therefore take turns, per key. Without that, a row could be
// written between the lookup and the delete and be left pointing at nothing. One process writes this
// cache; the turns are held on globalThis so that two copies of this module share them.

const G = globalThis as unknown as { __ggThumbnailTurns?: Map<string, Promise<unknown>> }

/** Runs `task` after every earlier task for `key` has settled. */
function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const turns = (G.__ggThumbnailTurns ??= new Map())
  const result = (turns.get(key) ?? Promise.resolve()).then(task)
  const settled: Promise<unknown> = result
    .catch(() => undefined)
    .then(() => {
      if (turns.get(key) === settled) turns.delete(key)
    })
  turns.set(key, settled)
  return result
}

/**
 * Deletes a cached thumbnail that no metadata row refers to any more. Call it only once the row that
 * owned `key` is stored without it, or is gone. It never fails the analysis: when the lookup or the
 * delete does not work, the file stays in the cache.
 */
async function releaseThumbnail({ payload, cache }: AnalysisDeps, key: string): Promise<void> {
  try {
    await inTurn(key, async () => {
      const references = await payload.find({ collection: 'file-metadata', where: { thumbnailKey: { equals: key } }, limit: 1, depth: 0 })
      // Anything but a clear "none" keeps the file: a lookup without a list throws here.
      if (references.docs.length === 0) await cache.delete(key)
    })
  } catch {
    // A thumbnail left behind costs a little space; a wrong delete would break another row.
  }
}

// ------------------------------------------------------------------ invalidation generations
// invalidateAnalyses marks stored results out of date (a project file moved). A job that was already
// running read the old state and must not store its result as current afterwards. Each invalidation of
// a source takes a generation number and remembers which folders it covers; a job notes the number when
// it starts and, right before it writes, asks whether a later invalidation covers its file. Held on
// globalThis, like the thumbnail turns, so that two copies of this module agree.

interface InvalidationLog {
  gen: number
  /** Most recent last. Folders are relPaths without a trailing slash; '' is the whole source. */
  entries: { gen: number; folders: readonly string[] }[]
}
const INVALIDATION_LOG_LIMIT = 64
const IG = globalThis as unknown as { __ggInvalidations?: Map<string, InvalidationLog> }
const invalidations = (): Map<string, InvalidationLog> => (IG.__ggInvalidations ??= new Map())

/** The source's current invalidation generation. Take it before reading anything an invalidation could change. */
export function invalidationMark(sourceId: string): number {
  return invalidations().get(sourceId)?.gen ?? 0
}

/** Records an invalidation of the files under `folders` ('' or none: the whole source). */
export function noteInvalidation(sourceId: string, folders?: readonly string[]): void {
  const all = invalidations()
  const log = all.get(sourceId) ?? { gen: 0, entries: [] }
  all.set(sourceId, log)
  log.entries.push({ gen: ++log.gen, folders: folders?.length ? folders : [''] })
  if (log.entries.length > INVALIDATION_LOG_LIMIT) log.entries.splice(0, log.entries.length - INVALIDATION_LOG_LIMIT)
}

/** Whether an invalidation after `since` covers this path. A history cut short counts as covering. */
function invalidatedSince(sourceId: string, relPath: string, since: number): boolean {
  const log = invalidations().get(sourceId)
  if (!log || log.gen <= since) return false
  if ((log.entries[0]?.gen ?? 0) > since + 1) return true
  return log.entries.some((e) => e.gen > since && e.folders.some((f) => f === '' || relPath.startsWith(`${f}/`)))
}

/** The error a run reports for a result it did not store because the file, or what it was built from, changed meanwhile. */
export const SUPERSEDED = 'superseded'

/** How a file now differs from the record a run started with: gone (or code), moved, or unchanged. */
async function currentState({ payload }: AnalysisDeps, file: FileDoc): Promise<'ok' | 'gone' | 'moved'> {
  let now: FileDoc | null | undefined
  try {
    now = (await payload.findByID({ collection: 'files', id: asId(file.id), depth: 0 })) as FileDoc | null
  } catch {
    return 'ok' // not readable now: do not drop a result for that
  }
  if (!now || now.status !== 'present' || now.class === 'code' || isCodeFile(now.name)) return 'gone'
  return now.relPath === file.relPath ? 'ok' : 'moved'
}

/**
 * Runs every accepting analyzer on one file record. Never throws: failures are recorded on the
 * analyzer's row (previous data and tags stay), and reported. Once `signal` is aborted no further
 * analyzer starts, and one that has not finished stores nothing, not even an error.
 */
export async function runAnalysis(deps: AnalysisDeps, fileRecordId: string | number, opts: { signal?: AbortSignal } = {}): Promise<RunReport> {
  const report: RunReport = { fileRecordId, ran: [], skipped: [], failed: [] }
  const { payload, analyzers } = deps
  let file: FileDoc
  try {
    file = (await payload.findByID({ collection: 'files', id: asId(fileRecordId), depth: 0 })) as FileDoc
  } catch {
    return report // no such record: nothing to analyze
  }
  // Never hand code files, or files that are not on disk, to an analyzer.
  if (file.class === 'code' || isCodeFile(file.name) || file.status !== 'present') {
    // A file that is gone (or now counts as code) is not a source of references or keys any more. Its
    // analyses run again if it comes back: their stored version is reset, their data stays.
    if (file.status === 'missing' || file.class === 'code' || isCodeFile(file.name)) {
      try {
        await retireFile(deps, file)
      } catch (e) {
        report.failed.push({ analyzer: '*', error: errMsg(e) })
      }
    }
    return report
  }

  const key = String(file.id)
  const since = invalidationMark(String(file.sourceId)) // before any analyzer reads what an invalidation changes
  // Read all stored metadata rows for this file once (indexed on fileRecordId) and reuse for every analyzer.
  let storedBy: Map<string, StoredRow> | undefined
  const storedRows = async (): Promise<Map<string, StoredRow>> =>
    (storedBy ??= new Map(
      ((await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: key } }, limit: 200, pagination: false, depth: 0 })).docs as unknown as StoredRow[]).map((r) => [r.analyzer, r]),
    ))

  for (const analyzer of analyzers) {
    if (opts.signal?.aborted) break
    try {
      if (!analyzer.accepts(file)) {
        // The file was renamed to something this analyzer no longer takes: what it stored is stale.
        const old = (await storedRows()).get(analyzer.id)
        if (old) await dropStored(deps, file, analyzer.id, old, report, opts.signal)
        continue
      }
      const checksum = file.checksum
      if (!checksum) {
        report.skipped.push(analyzer.id) // not hashed yet; analysis is keyed by checksum
        continue
      }
      const existing = (await storedRows()).get(analyzer.id)
      // A move with the same bytes still changes what was built from the path (target and owner paths).
      const moved = existing?.data?.[LOCATION] !== undefined && existing.data[LOCATION] !== file.relPath
      let thumbMissing = false
      if (existing && !existing.error && existing.checksum === checksum && existing.analyzerVersion === analyzer.version && !moved) {
        thumbMissing = Boolean(existing.thumbnailKey) && !(await deps.cache.has(existing.thumbnailKey!).catch(() => true))
        if (!thumbMissing) {
          report.skipped.push(analyzer.id)
          continue
        }
      }
      await runOne(deps, analyzer, file, checksum, existing, report, since, opts.signal, thumbMissing)
    } catch (e) {
      report.failed.push({ analyzer: analyzer.id, error: errMsg(e) })
    }
  }
  return report
}

/** What the runner reads of a stored metadata row. */
interface StoredRow {
  id: string | number
  analyzer: string
  checksum?: string | null
  analyzerVersion?: number | null
  error?: string | null
  thumbnailKey?: string | null
  data?: Record<string, unknown> | null
}

/**
 * Reserved key in a stored result that emitted references or keys: the path the file had when they were
 * built. A file that moves with unchanged content is analysed again because of it.
 */
const LOCATION = '_relPath'

/** The keys a file's analyzer wrote (all analyzers when none is named), as stored. */
async function keysWritten({ payload }: AnalysisDeps, fileId: string, analyzer?: string): Promise<string[]> {
  const where: Where = analyzer ? { and: [{ writerFileId: { equals: fileId } }, { analyzer: { equals: analyzer } }] } : { writerFileId: { equals: fileId } }
  const rows = await payload.find({ collection: 'file-keys', where, select: { key: true }, limit: REFERENCE_LIMITS.keysPerFile + 1, pagination: false, depth: 0, overrideAccess: true })
  return rows.docs.map((d) => String((d as { key: string }).key))
}

/** Rows elsewhere that were resolved through keys that no longer have this owner read as unresolved again. */
const releaseKeys = async ({ payload }: AnalysisDeps, keys: readonly string[]): Promise<void> => {
  if (keys.length) await resolveWaitingOn(payload, { keys })
}

/** Removes what an analyzer stored for a file it no longer accepts: tags, references, keys, the row, the thumbnail. */
async function dropStored(deps: AnalysisDeps, file: FileDoc, analyzerId: string, row: StoredRow, report: RunReport, signal?: AbortSignal): Promise<void> {
  const { payload } = deps
  await applyDerivedTags(payload, { relationTo: 'files', value: file.id }, analyzerId, [])
  const keys = await keysWritten(deps, String(file.id), analyzerId)
  await deleteForAnalyzer(payload, String(file.id), analyzerId)
  await releaseKeys(deps, keys)
  await payload.delete({ collection: 'file-metadata', id: row.id, depth: 0 })
  ;(report.removed ??= []).push(analyzerId)
  if (row.thumbnailKey && !signal?.aborted) await releaseThumbnail(deps, row.thumbnailKey)
}

/** A file that is gone: its references and keys go, and the analyses that wrote them are stale for when it returns. */
async function retireFile(deps: AnalysisDeps, file: FileDoc): Promise<void> {
  const { payload } = deps
  const keys = await keysWritten(deps, String(file.id))
  const analyzers = await deleteForFile(payload, String(file.id))
  await releaseKeys(deps, keys)
  if (!analyzers.length) return
  await payload.update({
    collection: 'file-metadata',
    where: { and: [{ fileRecordId: { equals: String(file.id) } }, { analyzer: { in: analyzers } }] },
    data: { analyzerVersion: 0 },
    depth: 0,
  })
}

async function runOne(
  deps: AnalysisDeps,
  analyzer: Analyzer,
  file: FileDoc,
  checksum: string,
  existing: StoredRow | undefined,
  report: RunReport,
  since: number,
  signal?: AbortSignal,
  thumbMissing = false,
): Promise<void> {
  const { payload, cache, access } = deps
  const fileRecordId = String(file.id)
  const existingId = existing?.id
  let storing = false
  let createdId: string | number | undefined // the row this run created, so that a later failure updates it
  try {
    if (signal?.aborted) return // cancelled during the lookup
    const result = await analyzer.analyze({ file, access, signal, previousError: existing?.error ?? undefined })
    if (signal?.aborted) return // the next pass over this file analyses it again
    // What this result was built from may have changed while the analyzer ran: a project file moved, or the
    // file itself went, became code or moved. Storing it now would mark old facts as current (or write
    // rows for a deleted file), so it is dropped; the report says so and the next pass runs again.
    if (invalidatedSince(String(file.sourceId), file.relPath, since) || (await currentState(deps, file)) !== 'ok') {
      report.failed.push({ analyzer: analyzer.id, error: SUPERSEDED })
      return
    }
    storing = true
    if (result.notApplicable) {
      // Tags first: if that or the delete fails, the row is still there and the next pass tries again.
      // Its references and keys go before the row, for the same reason.
      if (existingId !== undefined) {
        await applyDerivedTags(payload, { relationTo: 'files', value: file.id }, analyzer.id, [])
        const dropped = await keysWritten(deps, fileRecordId, analyzer.id)
        await deleteForAnalyzer(payload, fileRecordId, analyzer.id)
        await releaseKeys(deps, dropped)
        await payload.delete({ collection: 'file-metadata', id: existingId, depth: 0 })
        ;(report.removed ??= []).push(analyzer.id)
        if (existing?.thumbnailKey && !signal?.aborted) await releaseThumbnail(deps, existing.thumbnailKey)
      }
      report.skipped.push(analyzer.id)
      return
    }
    const thumbnail = result.thumbnail && result.thumbnail.byteLength > 0 ? result.thumbnail : undefined
    const thumbnailKey = thumbnail ? `thumbnails/${checksumHex(checksum) || String(file.id)}-256.webp` : undefined
    // After a failure to make the picture the row goes on referring to the one it had (unless it was already missing in cache).
    const keptKey = !thumbnail && result.thumbnailFailed && !thumbMissing ? (existing?.thumbnailKey ?? undefined) : undefined
    const data = {
      fileRecordId,
      analyzer: analyzer.id,
      analyzerVersion: analyzer.version,
      checksum,
      data: { ...(result.metadata as { [k: string]: unknown }), ...(result.references !== undefined || result.keys !== undefined ? { [LOCATION]: file.relPath } : {}) },
      thumbnailKey: thumbnailKey ?? keptKey ?? null,
      error: null,
      analyzedAt: new Date().toISOString(),
    }
    const writeRow = async (): Promise<void> => {
      if (existingId !== undefined) await payload.update({ collection: 'file-metadata', id: existingId, data, depth: 0 })
      else createdId = (await payload.create({ collection: 'file-metadata', data, depth: 0 })).id
    }
    if (thumbnail && thumbnailKey) {
      await inTurn(thumbnailKey, async () => {
        await cache.put(thumbnailKey, thumbnail)
        await writeRow()
      })
    } else {
      await writeRow()
    }
    await applyDerivedTags(payload, { relationTo: 'files', value: file.id }, analyzer.id, result.tags)
    // References and keys (undefined: this analyzer does not emit them; rows stay). Keys first, so that a
    // reference to a key of this very file resolves.
    if (result.keys !== undefined) {
      const before = await keysWritten(deps, fileRecordId, analyzer.id) // keys this pass no longer declares lose their owner
      await replaceKeys(payload, { writerFileId: fileRecordId, analyzer: analyzer.id, keys: result.keys })
      await resolveKeysOf(payload, fileRecordId)
      // References elsewhere that wait for one of these keys (a scene analysed before its owner was).
      await resolveWaitingOn(payload, { keys: [...new Set([...before, ...validateKeys(result.keys).items.map((k) => k.key)])] })
    }
    if (result.references !== undefined) {
      await replaceReferences(payload, { sourceFileId: fileRecordId, analyzer: analyzer.id, refs: result.references })
      await resolveReferencesOf(payload, fileRecordId, analyzer.id)
    }
    // The window between that check and the writes is small but real: look once more. An invalidation that
    // came in meanwhile makes the stored row out of date again; a file that went is retired as at its removal.
    const invalidated = invalidatedSince(String(file.sourceId), file.relPath, since)
    const state = await currentState(deps, file)
    if (state === 'gone') await retireFile(deps, file)
    if (invalidated || state !== 'ok') {
      const rowId = existingId ?? createdId
      if (rowId !== undefined && state !== 'gone') await payload.update({ collection: 'file-metadata', id: rowId, data: { analyzerVersion: 0 }, depth: 0 })
      report.failed.push({ analyzer: analyzer.id, error: SUPERSEDED })
      return
    }
    report.ran.push(analyzer.id)
    // Last, so that nothing is deleted after any failure. Only a stored result without a thumbnail
    // gives one up; an error keeps the row's old data and key.
    if (!thumbnailKey && !keptKey && existing?.thumbnailKey && !signal?.aborted) await releaseThumbnail(deps, existing.thumbnailKey)
  } catch (e) {
    // A cancel is not the file's fault. A failed write is recorded even then: without the error a row
    // that was half stored would count as done.
    if (signal?.aborted && !storing) return
    const error = errMsg(e)
    report.failed.push({ analyzer: analyzer.id, error })
    if (e instanceof UnjudgedFileError) return
    try {
      // Keep data, checksum and version from the last success; only note the error.
      const rowId = existingId ?? createdId
      if (rowId !== undefined) await payload.update({ collection: 'file-metadata', id: rowId, data: { error }, depth: 0 })
      else
        await payload.create({
          collection: 'file-metadata',
          data: { fileRecordId, analyzer: analyzer.id, analyzerVersion: analyzer.version, checksum, error, analyzedAt: new Date().toISOString() },
          depth: 0,
        })
    } catch {
      // The error is already in the report; a failed bookkeeping write must not escape.
    }
  }
}

/**
 * Makes the stored analyses of some analyzer in one folder source count as out of date, so that the next
 * pass runs them again (their data stays until then). For what a single file's own bytes and path do not
 * show: a project file that moved changes what the files below it refer to.
 */
export async function invalidateAnalyses(
  { payload }: AnalysisDeps,
  opts: { sourceId: string; analyzer: string; exts: readonly string[]; /** Only files under these folders (relPaths); '' is the whole source. Default: the whole source. */ folders?: readonly string[] },
): Promise<number> {
  let n = 0
  const folders = opts.folders?.length ? opts.folders : ['']
  const covered = (relPath: string) => folders.some((f) => f === '' || relPath.startsWith(`${f}/`))
  // Jobs that started before this must not store what they read: noted first, so that none slips by, and
  // again at the end for those that started in between.
  noteInvalidation(opts.sourceId, folders)
  for (let page = 1; ; page++) {
    const r = await payload.find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: opts.sourceId } }, { ext: { in: [...opts.exts] } }] },
      select: { relPath: true },
      limit: 500,
      page,
      depth: 0,
      pagination: true,
    })
    const ids = r.docs.filter((d) => covered(String(d.relPath))).map((d) => String(d.id))
    if (ids.length) {
      const u = await payload.update({ collection: 'file-metadata', where: { and: [{ analyzer: { equals: opts.analyzer } }, { fileRecordId: { in: ids } }] }, data: { analyzerVersion: 0 }, depth: 0 })
      n += u.docs.length
    }
    if (!r.hasNextPage) break
  }
  noteInvalidation(opts.sourceId, folders)
  return n
}

/** Files larger than this (the record's `size`, bytes) share one slot and run one at a time. */
export const BIG_FILE_BYTES = 64 * 1024 * 1024

/** Analyzes all present, non-code files, a bounded number at a time. */
export async function analyzePending(
  deps: AnalysisDeps,
  opts: { sourceId?: string; concurrency?: number } = {},
): Promise<RunReport[]> {
  const concurrency = Math.max(1, opts.concurrency ?? 2)
  const reports: RunReport[] = []
  const where: Where = {
    and: [
      { status: { equals: 'present' } },
      { class: { not_equals: 'code' } },
      ...(opts.sourceId ? [{ sourceId: { equals: opts.sourceId } }] : []),
    ],
  }
  const items: { id: string | number; big: boolean }[] = []
  for (let page = 1; ; page++) {
    const r = await deps.payload.find({ collection: 'files', where, limit: 500, page, depth: 0, pagination: true })
    for (const d of r.docs) items.push({ id: d.id, big: (d.size ?? 0) > BIG_FILE_BYTES })
    if (!r.hasNextPage) break
  }
  let next = 0
  // One shared slot for big files: each waits for the previous big file to settle.
  let bigTail: Promise<unknown> = Promise.resolve()
  const worker = async () => {
    while (next < items.length) {
      const { id, big } = items[next++]!
      if (!big) {
        reports.push(await runAnalysis(deps, id))
        continue
      }
      const run = bigTail.then(() => runAnalysis(deps, id))
      bigTail = run.catch(() => undefined)
      reports.push(await run)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return reports
}
