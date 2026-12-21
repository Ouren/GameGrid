/** Small helpers the audits share. */
import type { Payload } from 'payload'

import { CHUNK } from '../model/tx'

export type AuditMetaRow = {
  fileRecordId?: unknown
  analyzer: string
  data?: unknown
  error?: string | null
}

/**
 * Yields batches of files paired with their grouped `file-metadata` rows.
 * Centralizes `CHUNK` pagination, cooperative cancellation (`yieldNow`), optional analyzer
 * filtering, and `fileRecordId` grouping across all metadata-driven audits.
 */
export async function* eachMetadataBatch<T extends { id: number | string }>(
  payload: Payload,
  files: readonly T[],
  signal: AbortSignal,
  opts: { analyzer?: string; chunkSize?: number } = {},
): AsyncGenerator<{ batch: T[]; ids: string[]; byFile: Map<string, AuditMetaRow[]> }> {
  const step = opts.chunkSize ?? CHUNK
  for (let i = 0; i < files.length; i += step) {
    await yieldNow(signal)
    const batch = files.slice(i, i + step) as T[]
    const ids = batch.map((f) => String(f.id))
    const where = opts.analyzer
      ? { and: [{ fileRecordId: { in: ids } }, { analyzer: { equals: opts.analyzer } }] }
      : { fileRecordId: { in: ids } }
    const metaRes = await payload.find({
      collection: 'file-metadata',
      where: where as never,
      select: { fileRecordId: true, analyzer: true, data: true, error: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    const byFile = new Map<string, AuditMetaRow[]>()
    for (const row of metaRes.docs as AuditMetaRow[]) {
      const fid = String(row.fileRecordId ?? '')
      const list = byFile.get(fid)
      if (list) list.push(row)
      else byFile.set(fid, [row])
    }
    yield { batch, ids, byFile }
  }
}

/** The folder of a root-relative path; '.' is the root. */
export const folderOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf('/'))) || '.'

/** Lets requests in during a long pass, and lets a cancel take hold. */
export async function yieldNow(signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  signal.throwIfAborted()
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit && value < 100 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
