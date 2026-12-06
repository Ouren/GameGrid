/** A9: which exported files are older than their authoring files? Reads the stale-export derived tag. */
import { z } from 'zod'

import { STALE_TAG } from '../indexer/exportLinks'
import { effectiveTagNamesFor, targetKeyOf } from '../model/tags'
import { CHUNK } from '../model/tx'
import type { Audit, AuditFile } from './types'
import { yieldNow } from './util'

const relId = (v: unknown): string | null => {
  const raw = v && typeof v === 'object' ? (v as { id?: unknown }).id : v
  return typeof raw === 'number' || typeof raw === 'string' ? String(raw) : null
}

export const staleExportsAudit: Audit<Record<string, never>> = {
  id: 'stale-exports',
  title: 'Stale or unpublished exports',
  question: 'Which exported files are older than their authoring files?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const [tagged, files] = await Promise.all([
      effectiveTagNamesFor(ctx.payload, [{ value: STALE_TAG, exact: true }]),
      ctx.files(),
    ])
    const reportedIds = new Set<string>()
    let seen = 0
    for (const file of files) {
      if (++seen % 1000 === 0) await yieldNow(ctx.signal)
      const names = tagged.get(targetKeyOf({ relationTo: 'files', value: file.id }))
      if (!names?.includes(STALE_TAG)) continue
      reportedIds.add(String(file.id))
      yield {
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'stale-export',
        message: 'authoring file is newer than this export',
        suggestion: 'Re-export from the authoring file or check the link.',
      }
    }

    // Unreal AssetImportData source provenance: flag `.uasset`/`.umap` files whose resolved source import is newer.
    if (!files.length) return
    const fileById = new Map<string, AuditFile>(files.map((f) => [String(f.id), f]))
    const fileIds = files.map((f) => String(f.id))
    for (let i = 0; i < fileIds.length; i += CHUNK) {
      await yieldNow(ctx.signal)
      const batch = fileIds.slice(i, i + CHUNK)
      const refs = await ctx.payload.find({
        collection: 'file-references',
        where: {
          and: [
            { sourceFileId: { in: batch } },
            { kind: { equals: 'source-import' } },
            { targetFileId: { not_equals: null } },
          ],
        },
        select: { sourceFileId: true, targetFileId: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      for (const r of refs.docs) {
        const srcId = String(r.sourceFileId)
        if (reportedIds.has(srcId)) continue
        const tgtId = relId(r.targetFileId)
        if (!tgtId) continue
        const src = fileById.get(srcId)
        const tgt = fileById.get(tgtId)
        if (!src || !tgt || tgt.mtimeMs <= src.mtimeMs) continue
        reportedIds.add(srcId)
        yield {
          fileId: src.id,
          sourceId: src.sourceId,
          path: src.relPath,
          severity: 'warning',
          code: 'stale-export',
          message: `source import ${tgt.relPath} is newer than this Unreal asset`,
          suggestion: 'Re-import the source file in Unreal Engine.',
        }
      }
    }
  },
}
