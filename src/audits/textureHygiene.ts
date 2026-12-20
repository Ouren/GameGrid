/**
 * Texture & VRAM hygiene audit: flags NPOT dimensions, oversize (> 4096 px) textures,
 * heavy single-texture GPU memory (>= 16 MB), and Unity TextureImporter Read/Write enabled.
 */
import { z } from 'zod'

import { evaluateTextureHygiene, nextPowerOfTwo } from '../model/textureHygiene'
import { CHUNK } from '../model/tx'
import type { Audit } from './types'
import { yieldNow } from './util'

export { evaluateTextureHygiene, nextPowerOfTwo }

type MetaRow = { fileRecordId?: unknown; analyzer: string; data?: unknown; error?: string | null }

export const textureHygieneAudit: Audit<Record<string, never>> = {
  id: 'texture-hygiene',
  title: 'Texture & VRAM health',
  question: 'Which textures have non-power-of-two sizes, oversize dimensions, heavy VRAM, or Unity Read/Write enabled?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const files = await ctx.files()
    if (!files.length) return

    for (let i = 0; i < files.length; i += CHUNK) {
      await yieldNow(ctx.signal)
      const batch = files.slice(i, i + CHUNK)
      const ids = batch.map((f) => String(f.id))
      const [metaRes, metaRefsRes] = await Promise.all([
        ctx.payload.find({
          collection: 'file-metadata',
          where: { fileRecordId: { in: ids } },
          select: { fileRecordId: true, analyzer: true, data: true, error: true },
          limit: 0,
          pagination: false,
          depth: 0,
        }),
        ctx.payload.find({
          collection: 'file-references',
          where: { and: [{ targetFileId: { in: ids } }, { kind: { equals: 'meta-of' } }] },
          select: { sourceFileId: true, targetFileId: true },
          limit: 0,
          pagination: false,
          depth: 0,
        }),
      ])

      const byFile = new Map<string, MetaRow[]>()
      for (const row of metaRes.docs as MetaRow[]) {
        const fid = String(row.fileRecordId ?? '')
        const list = byFile.get(fid)
        if (list) list.push(row)
        else byFile.set(fid, [row])
      }

      // Resolve hidden Unity `.meta` sidecar rows attached via `meta-of` references so
      // `unity-readable-texture` fires on the texture asset even though `.meta` files are excluded from `ctx.files()`.
      const sidecarByTarget = new Map<string, string[]>()
      const sidecarIds: string[] = []
      for (const ref of metaRefsRes.docs as { sourceFileId?: unknown; targetFileId?: unknown }[]) {
        const src = String(ref.sourceFileId ?? '')
        const tgt = String(ref.targetFileId ?? '')
        if (!src || !tgt) continue
        sidecarIds.push(src)
        const list = sidecarByTarget.get(tgt)
        if (list) list.push(src)
        else sidecarByTarget.set(tgt, [src])
      }
      if (sidecarIds.length > 0) {
        const uniqueSidecars = [...new Set(sidecarIds)]
        const sidecarMetaById = new Map<string, MetaRow>()
        for (let j = 0; j < uniqueSidecars.length; j += CHUNK) {
          const part = uniqueSidecars.slice(j, j + CHUNK)
          const sidecarMetaRes = await ctx.payload.find({
            collection: 'file-metadata',
            where: { and: [{ fileRecordId: { in: part } }, { analyzer: { equals: 'unity-meta' } }] },
            select: { fileRecordId: true, analyzer: true, data: true, error: true },
            limit: 0,
            pagination: false,
            depth: 0,
          })
          for (const row of sidecarMetaRes.docs as MetaRow[]) {
            sidecarMetaById.set(String(row.fileRecordId ?? ''), row)
          }
        }
        for (const [targetId, srcIds] of sidecarByTarget.entries()) {
          const existing = byFile.get(targetId) ?? []
          if (existing.some((r) => r.analyzer === 'unity-meta')) continue
          for (const srcId of srcIds) {
            const sidecarRow = sidecarMetaById.get(srcId)
            if (sidecarRow) {
              if (!byFile.has(targetId)) byFile.set(targetId, [sidecarRow])
              else byFile.get(targetId)!.push(sidecarRow)
              break
            }
          }
        }
      }

      for (const file of batch) {
        const rows = byFile.get(String(file.id)) ?? []
        if (!rows.length) continue
        for (const finding of evaluateTextureHygiene(file, rows)) {
          yield finding
        }
      }
    }
  },
}
