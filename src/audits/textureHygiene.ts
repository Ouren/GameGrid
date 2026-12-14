/**
 * Texture & VRAM hygiene audit: flags NPOT dimensions, oversize (> 4096 px) textures,
 * heavy single-texture GPU memory (>= 16 MB), and Unity TextureImporter Read/Write enabled.
 */
import { z } from 'zod'

import { extractFileSpecs } from '../model/fileSpecs'
import { CHUNK } from '../model/tx'
import type { Audit, Finding } from './types'
import { formatBytes, yieldNow } from './util'

type MetaRow = { fileRecordId?: unknown; analyzer: string; data?: unknown; error?: string | null }

const OVERSIZE_SIDE = 4096
const NPOT_MIN_SIDE = 64
const HIGH_VRAM_BYTES = 16 * 1024 * 1024
const UI_PATH_RE = /(?:^|\/)(?:ui|hud|icons?|sprites?|screenshots?|thumbnails?|fonts?)\//i

const isPowerOfTwo = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0

/** Smallest power of two greater than or equal to `n` (clamped at 1). */
export function nextPowerOfTwo(n: number): number {
  const safe = Math.max(1, Math.ceil(n))
  let p = 1
  while (p < safe) p <<= 1
  return p
}

/** Pure per-file texture & VRAM evaluator shared by the audit runner and tests. */
export function evaluateTextureHygiene(
  file: { id: number; sourceId: string; relPath: string; assetType?: string; size?: number },
  rows: readonly { analyzer: string; data?: unknown; error?: string | null }[],
): Finding[] {
  const findings: Finding[] = []
  const gmRow = rows.find((r) => !r.error && r.analyzer === 'gamemaker' && r.data && typeof r.data === 'object')?.data as
    | Record<string, unknown>
    | undefined
  if (gmRow?.resourceType === 'sprite') return findings

  const ext = file.relPath.split('.').pop() ?? ''
  const specs = extractFileSpecs({ ext, assetType: file.assetType, size: file.size }, rows)

  if (specs.category === 'texture' && specs.width && specs.height) {
    const w = specs.width
    const h = specs.height

    if ((w > NPOT_MIN_SIDE || h > NPOT_MIN_SIDE) && (!isPowerOfTwo(w) || !isPowerOfTwo(h))) {
      const targetW = nextPowerOfTwo(w)
      const targetH = nextPowerOfTwo(h)
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: UI_PATH_RE.test(file.relPath) ? 'info' : 'warning',
        code: 'npot-texture',
        message: `Non-power-of-two texture (${w}x${h})`,
        suggestion: `Resize to power-of-two dimensions (${targetW}x${targetH}) for GPU mipmaps and block compression.`,
        data: { width: w, height: h, suggestedWidth: targetW, suggestedHeight: targetH },
      })
    }

    if (w > OVERSIZE_SIDE || h > OVERSIZE_SIDE) {
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'oversize-texture',
        message: `Oversize texture (${w}x${h}, over ${OVERSIZE_SIDE} px)`,
        suggestion: 'Downscale source artwork or set a Max Texture Size cap in engine import settings.',
        data: { width: w, height: h, limitPx: OVERSIZE_SIDE },
      })
    }

    if (specs.estimatedVramBytes !== undefined && specs.estimatedVramBytes >= HIGH_VRAM_BYTES) {
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'high-vram-texture',
        message: `Estimated GPU memory ${formatBytes(specs.estimatedVramBytes)} (16 MB or larger for one texture)`,
        suggestion: 'Enable GPU block compression (BC/DXT/ASTC) or lower max texture resolution.',
        data: { estimatedVramBytes: specs.estimatedVramBytes, width: w, height: h },
      })
    }
  }

  const unityMeta = rows.find((r) => !r.error && r.analyzer === 'unity-meta' && r.data && typeof r.data === 'object')?.data as
    | Record<string, unknown>
    | undefined
  if (unityMeta && unityMeta.importer === 'TextureImporter' && unityMeta.isReadable === true) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'unity-readable-texture',
      message: 'Unity TextureImporter has Read/Write enabled (doubles runtime texture memory)',
      suggestion: 'Disable Read/Write in Unity Import Settings unless runtime CPU pixel reads are required.',
      data: { importer: 'TextureImporter', isReadable: true },
    })
  }

  return findings
}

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
