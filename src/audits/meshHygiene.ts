/**
 * 3D mesh & rig hygiene audit: flags high-poly meshes (outside Nanite), excessive material
 * draw-call slots, heavy skeletal rigs (> 128 bones), missing glTF external texture references,
 * heavy raw interchange formats (.obj/.stl/.dae/.ply >= 10 MB), and large uncompressed glTF/GLB
 * assets without Draco or Meshopt compression. DB-only: reads stored `file-metadata` rows.
 */
import { z } from 'zod'

import { extractFileSpecs } from '../model/fileSpecs'
import { CHUNK } from '../model/tx'
import type { Audit, Finding } from './types'
import { formatBytes, yieldNow } from './util'

type MetaRow = { fileRecordId?: unknown; analyzer: string; data?: unknown; error?: string | null }

const HIGH_POLY_TRIS = 100_000
const MAX_MATERIALS = 8
const MAX_BONES = 128
const HEAVY_INTERCHANGE_BYTES = 10 * 1024 * 1024
const UNCOMPRESSED_GLTF_TRIS = 50_000
const UNCOMPRESSED_GLTF_BYTES = 5 * 1024 * 1024
const INTERCHANGE_EXTS = new Set(['obj', 'stl', 'dae', 'ply'])

/** Pure per-file 3D mesh & rig evaluator shared by the audit runner and unit tests. */
export function evaluateMeshHygiene(
  file: { id: number; sourceId: string; relPath: string; assetType?: string; size?: number },
  rows: readonly { analyzer: string; data?: unknown; error?: string | null }[],
): Finding[] {
  const findings: Finding[] = []
  const ext = (file.relPath.split('.').pop() ?? '').toLowerCase()
  const specs = extractFileSpecs({ ext, assetType: file.assetType, size: file.size }, rows)
  if (specs.category !== 'mesh') return findings

  if (specs.triangles !== undefined && specs.triangles > HIGH_POLY_TRIS && specs.naniteEnabled !== true) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'high-poly-mesh',
      message: `High triangle count (${specs.triangles.toLocaleString('en-US')} tris without Nanite)`,
      suggestion: 'Decimate geometry, bake high-poly detail to normal maps, or add LOD levels.',
      data: { triangles: specs.triangles, limit: HIGH_POLY_TRIS },
    })
  }

  if (specs.materials !== undefined && specs.materials > MAX_MATERIALS) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'excessive-materials',
      message: `Too many material slots (${specs.materials} > ${MAX_MATERIALS})`,
      suggestion: 'Consolidate material slots or texture-atlas surfaces to reduce draw calls.',
      data: { materials: specs.materials, maxMaterials: MAX_MATERIALS },
    })
  }

  const gltfRow = rows.find((r) => !r.error && r.analyzer === 'gltf' && r.data && typeof r.data === 'object' && !Array.isArray(r.data))
  const gltfData = gltfRow?.data as Record<string, unknown> | undefined
  const rigBoneCount =
    gltfData?.rig && typeof gltfData.rig === 'object' && !Array.isArray(gltfData.rig)
      ? (gltfData.rig as Record<string, unknown>).boneCount
      : undefined
  const bones = specs.bones ?? (typeof rigBoneCount === 'number' && Number.isFinite(rigBoneCount) ? rigBoneCount : undefined)

  if (bones !== undefined && bones > MAX_BONES) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'excessive-bones',
      message: `Heavy skeletal rig (${bones} bones > ${MAX_BONES})`,
      suggestion: 'Trim unused twist/helper bones or split rigid attachments to fit GPU skinning limits.',
      data: { bones, maxBones: MAX_BONES },
    })
  }
  if (gltfData && Array.isArray(gltfData.missingImages) && gltfData.missingImages.length > 0) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'missing-gltf-textures',
      message: `glTF references ${gltfData.missingImages.length} missing image file${gltfData.missingImages.length === 1 ? '' : 's'}`,
      suggestion: 'Embed textures into GLB or repair the relative external texture URIs.',
      data: { missingCount: gltfData.missingImages.length },
    })
  }

  const size = typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0
  if (INTERCHANGE_EXTS.has(ext) && size >= HEAVY_INTERCHANGE_BYTES) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'info',
      code: 'heavy-uncompressed-mesh',
      message: `Heavy ${ext.toUpperCase()} mesh (${formatBytes(size)})`,
      suggestion: 'Convert large ASCII/raw interchange meshes to binary GLB or FBX to cut disk size and parse time.',
      data: { ext, sizeBytes: size },
    })
  }

  if (
    gltfData &&
    specs.triangles !== undefined &&
    specs.triangles >= UNCOMPRESSED_GLTF_TRIS &&
    size >= UNCOMPRESSED_GLTF_BYTES &&
    gltfData.draco !== true &&
    gltfData.meshopt !== true
  ) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'info',
      code: 'uncompressed-heavy-gltf',
      message: `Large glTF mesh (${specs.triangles.toLocaleString('en-US')} tris, ${formatBytes(size)}) without Draco or Meshopt`,
      suggestion: 'Apply Meshopt or Draco geometry compression if targeting smaller downloads or web builds.',
      data: { triangles: specs.triangles, sizeBytes: size },
    })
  }

  return findings
}

export const meshHygieneAudit: Audit<Record<string, never>> = {
  id: 'mesh-hygiene',
  title: '3D mesh & rig health',
  question: 'Which 3D models have very high triangle counts, excessive material draw calls, heavy bone rigs, missing glTF textures, or uncompressed geometry?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const files = await ctx.files()
    if (!files.length) return

    for (let i = 0; i < files.length; i += CHUNK) {
      await yieldNow(ctx.signal)
      const batch = files.slice(i, i + CHUNK)
      const ids = batch.map((f) => String(f.id))
      const metaRes = await ctx.payload.find({
        collection: 'file-metadata',
        where: { fileRecordId: { in: ids } },
        select: { fileRecordId: true, analyzer: true, data: true, error: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })

      const byFile = new Map<string, MetaRow[]>()
      for (const row of metaRes.docs as MetaRow[]) {
        const fid = String(row.fileRecordId ?? '')
        const list = byFile.get(fid)
        if (list) list.push(row)
        else byFile.set(fid, [row])
      }

      for (const file of batch) {
        const rows = byFile.get(String(file.id))
        if (!rows?.length) continue
        for (const finding of evaluateMeshHygiene(file, rows)) {
          yield finding
        }
      }
    }
  },
}
