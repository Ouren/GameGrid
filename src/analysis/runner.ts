import { applyDerivedTags } from '@/model/tags'
import { isCodeFile } from '@/lib/codeFiles'

import type { Where } from 'payload'

import type { AnalysisDeps, Analyzer, FileDoc, RunReport } from './types'

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 2000)

/** Cache keys are paths; keep only hex so a odd checksum format can never form a bad key. */
const checksumHex = (checksum: string): string => checksum.replace(/^[a-z0-9]+:/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase()

const asId = (id: string | number): string | number => (typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id)

/**
 * Runs every accepting analyzer on one file record. Never throws: failures are recorded on the
 * analyzer's row (previous data and tags stay), and reported.
 */
export async function runAnalysis(deps: AnalysisDeps, fileRecordId: string | number): Promise<RunReport> {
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
      await runOne(deps, analyzer, file, checksum, existing?.id, report)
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
  existingId: string | number | undefined,
  report: RunReport,
): Promise<void> {
  const { payload, cache, access } = deps
  const fileRecordId = String(file.id)
  try {
    const result = await analyzer.analyze({ file, access })
    let thumbnailKey: string | undefined
    if (result.thumbnail && result.thumbnail.byteLength > 0) {
      thumbnailKey = `thumbnails/${checksumHex(checksum) || String(file.id)}-256.webp`
      await cache.put(thumbnailKey, result.thumbnail)
    }
    const data = {
      fileRecordId,
      analyzer: analyzer.id,
      analyzerVersion: analyzer.version,
      checksum,
      data: result.metadata as { [k: string]: unknown },
      thumbnailKey: thumbnailKey ?? null,
      error: null,
      analyzedAt: new Date().toISOString(),
    }
    if (existingId !== undefined) await payload.update({ collection: 'file-metadata', id: existingId, data, depth: 0 })
    else await payload.create({ collection: 'file-metadata', data, depth: 0 })
    await applyDerivedTags(payload, { relationTo: 'files', value: file.id }, analyzer.id, result.tags)
    report.ran.push(analyzer.id)
  } catch (e) {
    const error = errMsg(e)
    report.failed.push({ analyzer: analyzer.id, error })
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
