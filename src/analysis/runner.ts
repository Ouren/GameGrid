import { applyDerivedTags } from '@/model/tags'
import { deleteForAnalyzer, replaceKeys, replaceReferences, resolveKeysOf, resolveReferencesOf } from '@/model/references'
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
  if (file.class === 'code' || isCodeFile(file.name) || file.status !== 'present') return report

  for (const analyzer of analyzers) {
    if (opts.signal?.aborted) break
    try {
      if (!analyzer.accepts(file)) continue
      const checksum = file.checksum
      if (!checksum) {
        report.skipped.push(analyzer.id) // not hashed yet; analysis is keyed by checksum
        continue
      }
      const key = String(file.id)
      const existing = (
        await payload.find({
          collection: 'file-metadata',
          where: { and: [{ fileRecordId: { equals: key } }, { analyzer: { equals: analyzer.id } }] },
          limit: 1,
          depth: 0,
        })
      ).docs[0]
      if (existing && !existing.error && existing.checksum === checksum && existing.analyzerVersion === analyzer.version) {
        report.skipped.push(analyzer.id)
        continue
      }
      await runOne(deps, analyzer, file, checksum, existing, report, opts.signal)
    } catch (e) {
      report.failed.push({ analyzer: analyzer.id, error: errMsg(e) })
    }
  }
  return report
}

async function runOne(
  deps: AnalysisDeps,
  analyzer: Analyzer,
  file: FileDoc,
  checksum: string,
  existing: { id: string | number; error?: string | null; thumbnailKey?: string | null } | undefined,
  report: RunReport,
  signal?: AbortSignal,
): Promise<void> {
  const { payload, cache, access } = deps
  const fileRecordId = String(file.id)
  const existingId = existing?.id
  let storing = false
  try {
    if (signal?.aborted) return // cancelled during the lookup
    const result = await analyzer.analyze({ file, access, signal, previousError: existing?.error ?? undefined })
    if (signal?.aborted) return // the next pass over this file analyses it again
    storing = true
    if (result.notApplicable) {
      // Tags first: if that or the delete fails, the row is still there and the next pass tries again.
      // Its references and keys go before the row, for the same reason.
      if (existingId !== undefined) {
        await applyDerivedTags(payload, { relationTo: 'files', value: file.id }, analyzer.id, [])
        await deleteForAnalyzer(payload, fileRecordId, analyzer.id)
        await payload.delete({ collection: 'file-metadata', id: existingId, depth: 0 })
        ;(report.removed ??= []).push(analyzer.id)
        if (existing?.thumbnailKey && !signal?.aborted) await releaseThumbnail(deps, existing.thumbnailKey)
      }
      report.skipped.push(analyzer.id)
      return
    }
    const thumbnail = result.thumbnail && result.thumbnail.byteLength > 0 ? result.thumbnail : undefined
    const thumbnailKey = thumbnail ? `thumbnails/${checksumHex(checksum) || String(file.id)}-256.webp` : undefined
    // After a failure to make the picture the row goes on referring to the one it had.
    const keptKey = !thumbnail && result.thumbnailFailed ? (existing?.thumbnailKey ?? undefined) : undefined
    const data = {
      fileRecordId,
      analyzer: analyzer.id,
      analyzerVersion: analyzer.version,
      checksum,
      data: result.metadata as { [k: string]: unknown },
      thumbnailKey: thumbnailKey ?? keptKey ?? null,
      error: null,
      analyzedAt: new Date().toISOString(),
    }
    const writeRow = async (): Promise<void> => {
      if (existingId !== undefined) await payload.update({ collection: 'file-metadata', id: existingId, data, depth: 0 })
      else await payload.create({ collection: 'file-metadata', data, depth: 0 })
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
      await replaceKeys(payload, { writerFileId: fileRecordId, analyzer: analyzer.id, keys: result.keys })
      await resolveKeysOf(payload, fileRecordId)
    }
    if (result.references !== undefined) {
      await replaceReferences(payload, { sourceFileId: fileRecordId, analyzer: analyzer.id, refs: result.references })
      await resolveReferencesOf(payload, fileRecordId, analyzer.id)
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
      if (existingId !== undefined) await payload.update({ collection: 'file-metadata', id: existingId, data: { error }, depth: 0 })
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
