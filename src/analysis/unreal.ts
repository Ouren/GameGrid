// Unreal 5 .uasset / .umap analyzer (runbook step 6, contract docs/contracts/step-6-engine.md section 4).
// Reads at most LIMITS.unrealHeaderBytes from the start of the file through FileAccess, plus up to
// two bounded ranged reads for the embedded FThumbnailTable and FObjectThumbnail when present.
// Export property bodies (.uexp) are never read. Parse failures in the header throw EngineParseError;
// thumbnail failures set `thumbnailFailed: true` without failing the asset's metadata analysis.

import { LIMITS } from '@/engine/limits'
import {
  buildUnrealReferences,
  parseAssetRegistryData,
  parseObjectThumbnail,
  parseThumbnailTable,
  pickThumbnailEntry,
  readUassetSummary,
  resolveUnrealSourceImports,
  UNREAL_AR_MAX_BYTES,
  UNREAL_THUMBNAIL_LIMITS,
  unrealClassTag,
  type UassetSummarySupported,
} from '@/engine/unreal'
import { REFERENCE_LIMITS } from '@/model/references'
import type { FileAccess } from '@/storage/fileAccess'

import { readRange } from './readRange'
import type { AnalysisResult, Analyzer, FileDoc } from './types'
import { encodeUnrealThumbnail } from './unrealThumbnail'

const EXTS = new Set(['uasset', 'umap'])
const extOf = (file: FileDoc): string => (file.ext ?? file.name?.split('.').pop() ?? '').toLowerCase().replace(/^\./, '')

async function sliceOrRead(
  headBytes: Uint8Array,
  access: FileAccess,
  file: FileDoc,
  offset: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (!Number.isInteger(offset) || offset <= 0) return null
  const knownSize =
    typeof file.size === 'number' && Number.isFinite(file.size) && file.size >= 0
      ? file.size
      : headBytes.byteLength < LIMITS.unrealHeaderBytes
        ? headBytes.byteLength
        : null
  if (knownSize !== null && offset >= knownSize) return null
  // Reuse the already-read head buffer when it covers the full needed range (zero extra I/O for <= 8 MiB files).
  const neededEnd = knownSize !== null ? Math.min(knownSize, offset + maxBytes) : offset + maxBytes
  if (offset < headBytes.byteLength && headBytes.byteLength >= neededEnd) {
    return headBytes.subarray(offset, neededEnd)
  }
  const len = knownSize !== null ? Math.min(maxBytes, knownSize - offset) : maxBytes
  if (len <= 0) return null
  return readRange(access, file.id, offset, len, signal)
}

async function extractThumbnail(
  headBytes: Uint8Array,
  summary: UassetSummarySupported,
  file: FileDoc,
  access: FileAccess,
  signal?: AbortSignal,
): Promise<{ thumbnail?: Uint8Array; failed?: boolean }> {
  if (summary.thumbnailTableOffset === null) return {}
  try {
    if (signal?.aborted) throw new Error('Unreal analysis aborted')
    const tableBytes = await sliceOrRead(headBytes, access, file, summary.thumbnailTableOffset, UNREAL_THUMBNAIL_LIMITS.maxTableBytes, signal)
    if (!tableBytes || tableBytes.byteLength === 0) return { failed: true }
    const entries = parseThumbnailTable(tableBytes)
    const entry = pickThumbnailEntry(entries, summary.assetClass, summary.assetName)
    if (!entry) return {}
    if (signal?.aborted) throw new Error('Unreal analysis aborted')
    const thumbBytes = await sliceOrRead(headBytes, access, file, entry.fileOffset, 12 + UNREAL_THUMBNAIL_LIMITS.maxImageBytes, signal)
    if (!thumbBytes || thumbBytes.byteLength === 0) return { failed: true }
    const parsed = parseObjectThumbnail(thumbBytes)
    if (!parsed) return {}
    if (signal?.aborted) throw new Error('Unreal analysis aborted')
    const webp = await encodeUnrealThumbnail(parsed)
    return { thumbnail: webp }
  } catch (e) {
    if (signal?.aborted) throw e
    return { failed: true }
  }
}

export const unrealAnalyzer: Analyzer = {
  id: 'unreal',
  // 2: UE 5.5-5.7 version support (1014-1018), improved class tags, sanitized/sorted metadata,
  //    Windows stream-cancel fix, and bounded embedded FObjectThumbnail -> 256 px WebP extraction.
  // 3: .umap header analysis (PersistentLevel actor breakdown + World Partition detection) and
  //    Uses / Used by dependency links for /Game/... and /<Plugin>/... imports & soft package refs.
  // 4: bounded AssetRegistryData specs (triangles, LODs, Nanite, Dimensions) and AssetImportData source-import provenance.
  // 5: UE5 PersistentGuid skip for AssetRegistryDataOffset and separate pixelFormat (Format) vs compressionSettings (CompressionSettings).
  // 6: deep StaticMesh (UV channels, lightmap res, collision prims, Nanite tris, vertex colors) & Texture2D (mips, NeverStream, VRAM).
  version: 6,
  exts: ['uasset', 'umap'],
  projectScoped: 'unreal',

  accepts(file) {
    return EXTS.has(extOf(file))
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const ext = extOf(file)
    // Almost every .uasset/.umap header fits in the cap: read small files whole (no stream).
    // Only a file known to be larger, or of unknown size, is read as a ranged stream cut at the cap.
    const small = typeof file.size === 'number' && file.size <= LIMITS.unrealHeaderBytes
    const bytes = small
      ? await access.readBytes(file.id, LIMITS.unrealHeaderBytes)
      : await readRange(access, file.id, 0, LIMITS.unrealHeaderBytes, signal)
    if (signal?.aborted) throw new Error('Unreal analysis aborted')
    const s = readUassetSummary(bytes)
    if (!s.supported) {
      return {
        tags: ['unreal', 'unreal-unsupported-version'],
        metadata: {
          supported: false,
          unsupportedReason: s.unsupportedReason,
          legacyVersion: s.legacyVersion,
          fileVersionUE4: s.fileVersionUE4,
          fileVersionUE5: s.fileVersionUE5,
        },
        references: [],
      }
    }
    const thumb = await extractThumbnail(bytes, s, file, access, signal)
    const arBytes = s.assetRegistryDataOffset !== null ? await sliceOrRead(bytes, access, file, s.assetRegistryDataOffset, UNREAL_AR_MAX_BYTES, signal).catch(() => null) : null
    const ar = arBytes ? parseAssetRegistryData(arBytes) : null
    const isMap = s.isMap || ext === 'umap'
    const classTag = isMap ? 'ue-map' : unrealClassTag(s.assetClass)
    const relPath = typeof file.relPath === 'string' ? file.relPath : ''
    const sourceImports = relPath && ar?.rawImportPaths.length ? resolveUnrealSourceImports(relPath, ar.rawImportPaths) : []
    const refResult = relPath
      ? buildUnrealReferences(relPath, s.packageName, s.packageRefs, {
          maxRefs: REFERENCE_LIMITS.perFile,
          maxPathLen: REFERENCE_LIMITS.path,
        })
      : { references: [], rejected: 0, truncated: false }
    const references = [
      ...refResult.references,
      ...sourceImports.slice(0, Math.max(0, REFERENCE_LIMITS.perFile - refResult.references.length)).map((targetPath) => ({
        kind: 'source-import' as const,
        targetPath,
      })),
    ]

    const metadata: Record<string, unknown> = {
      supported: true,
      legacyVersion: s.legacyVersion,
      fileVersionUE4: s.fileVersionUE4,
      fileVersionUE5: s.fileVersionUE5,
      packageName: s.packageName,
      packageFlags: s.packageFlags,
      names: s.names,
      imports: s.imports,
      exports: s.exports,
      assetClass: s.assetClass,
      assetName: s.assetName,
      importClasses: s.importClasses,
      textureRefs: s.textureRefs,
      hasThumbnail: Boolean(thumb.thumbnail),
      isMap,
      hasWorldPartition: s.hasWorldPartition,
    }
    if (isMap) {
      metadata.actorCount = s.actorCount
      metadata.actorClasses = s.actorClasses
    }
    if (s.headerTruncated) metadata.headerTruncated = true
    if (ar && Object.keys(ar.specs).length > 0) metadata.specs = ar.specs
    if (sourceImports.length > 0) metadata.sourceImports = sourceImports
    if (refResult.rejected > 0) metadata.rejectedReferences = refResult.rejected
    if (refResult.truncated) metadata.truncated = true

    const tags = ['unreal', classTag]
    if (ar?.specs.naniteEnabled === true) tags.push('ue-nanite')
    if ((ar?.specs.triangles ?? 0) > 100_000) tags.push('high-poly')

    const result: AnalysisResult = {
      tags,
      metadata,
      references,
    }
    if (thumb.thumbnail) result.thumbnail = thumb.thumbnail
    else if (thumb.failed) result.thumbnailFailed = true
    return result
  },
}
