/**
 * Engine-neutral Poster Policy (`src/preview/posterPolicy.ts`).
 * Single source of truth for poster-eligible file extensions, max byte caps, analyzer-backed
 * eligibility checks (Godot + Unity, with zero DB metadata queries for standalone 3D models),
 * and `file-references`-based dependency checksum invalidation. Never touches `fs`.
 */
import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import { outgoingForMany, usesOf } from '@/model/references'

const MB = 1024 * 1024

/** Shared max byte limit for browser-loaded non-glTF 3D model previews (`fbx`, `obj`, `stl`, `ply`, `dae`). */
export const MODEL_PREVIEW_MAX_BYTES = 128 * MB

/**
 * Single extension and size-cap table for cached 3D, material, and shader posters.
 * Consumed by `/runtime/posters/pending`, `POST /files/:id/poster`, and preview eligibility checks.
 */
export const POSTER_MAX_BYTES: Readonly<Record<string, number>> = {
  glb: 512 * MB,
  gltf: 512 * MB,
  fbx: MODEL_PREVIEW_MAX_BYTES,
  obj: MODEL_PREVIEW_MAX_BYTES,
  stl: MODEL_PREVIEW_MAX_BYTES,
  ply: MODEL_PREVIEW_MAX_BYTES,
  dae: MODEL_PREVIEW_MAX_BYTES,
  vox: 64 * MB,
  bbmodel: 32 * MB,
  tres: 32 * MB,
  tscn: 32 * MB,
  escn: 32 * MB,
  material: 32 * MB,
  gdshader: 256 * 1024,
  unity: 32 * MB,
  prefab: 32 * MB,
  mat: 32 * MB,
  mtl: 8 * MB,
  usd: 64 * MB,
  usda: 64 * MB,
  usdc: 64 * MB,
  usdz: 64 * MB,
  blend: 64 * MB,
}

export const POSTER_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(POSTER_MAX_BYTES))

/** Engine asset extensions requiring an analyzer metadata row and dependency-checksum invalidation. */
export const POSTER_ENGINE_ANALYZER: Readonly<Record<string, string>> = {
  tres: 'godot',
  tscn: 'godot',
  escn: 'godot',
  material: 'godot',
  gdshader: 'godot-shader',
  unity: 'unity',
  prefab: 'unity',
  mat: 'unity',
  mtl: 'mtl',
  usd: 'usd',
  usda: 'usd',
  usdc: 'usd',
  usdz: 'usd',
  blend: 'blender',
}

export const POSTER_DEP_REF_KINDS: ReadonlySet<string> = new Set([
  'texture',
  'external-texture',
  'usd-texture',
  'shader',
  'include',
  'material',
  'mesh',
  'prefab',
  'uses',
  'instances',
  'inherits',
])

export interface PosterCandidate {
  id: number | string
  ext?: string | null
  size: number
  checksum?: string | null
}

/** Returns the raw SHA-256 hex digest when the file meets poster extension/size/checksum rules, else null. */
export function eligibleBaseHex(f: PosterCandidate): string | null {
  const ext = (f.ext ?? '').toLowerCase()
  const cap = POSTER_MAX_BYTES[ext]
  if (cap === undefined || f.size > cap) return null
  return /^sha256:([0-9a-f]{64})$/.exec(f.checksum ?? '')?.[1] ?? null
}

/** True when an engine file's stored analyzer metadata describes a previewable poster target. */
export function isPosterMetaEligible(ext: string, data: Record<string, unknown>): boolean {
  const clean = ext.toLowerCase()
  if (clean === 'gdshader') {
    return data.compatibility === 'full' || data.compatibility === 'partial'
  }
  if (clean === 'tscn' || clean === 'escn') {
    return Boolean(data.scene3d && typeof data.scene3d === 'object')
  }
  if (clean === 'unity' || clean === 'prefab') {
    const s3 = data.scene3d as Record<string, unknown> | undefined
    if (!s3 || typeof s3 !== 'object' || !Array.isArray(s3.nodes)) return false
    return s3.nodes.some((n) => {
      if (!n || typeof n !== 'object' || Array.isArray(n)) return false
      const node = n as Record<string, unknown>
      return Boolean(node.primitive || node.meshGuid || node.prefabGuid)
    })
  }
  if (clean === 'mat') {
    return Boolean(data.pbrMaterial && typeof data.pbrMaterial === 'object')
  }
  if (clean === 'tres' || clean === 'material') {
    const mat = data.material as Record<string, unknown> | undefined
    if (!mat || typeof mat !== 'object') return false
    return mat.previewSupport === 'full' || mat.previewSupport === 'partial' || mat.previewSupport === 'shader'
  }
  if (clean === 'mtl') {
    return (Array.isArray(data.materialDefs) && data.materialDefs.length > 0) || (Array.isArray(data.textures) && data.textures.length > 0)
  }
  if (clean === 'usd' || clean === 'usda' || clean === 'usdc' || clean === 'usdz') {
    if (data.format === 'usdc' || data.format === 'usdz' || data.truncated === true) return true
    const primCounts = data.primCounts as Record<string, unknown> | undefined
    const hasMesh = Boolean(primCounts && typeof primCounts.mesh === 'number' && primCounts.mesh > 0)
    return hasMesh || (Array.isArray(data.materials) && data.materials.length > 0) || (Array.isArray(data.textures) && data.textures.length > 0)
  }
  if (clean === 'blend') {
    return Array.isArray(data.externalImages) && data.externalImages.length > 0
  }
  return true
}

/**
 * Checks whether a candidate can render a poster.
 * Standalone 3D models (`glb`/`gltf`/`fbx`/`obj`/`stl`/`ply`/`dae`) fast-path with zero DB queries.
 */
export async function isCandidatePosterable(payload: Payload, f: PosterCandidate): Promise<boolean> {
  const ext = (f.ext ?? '').toLowerCase()
  const analyzer = POSTER_ENGINE_ANALYZER[ext]
  if (!analyzer) return POSTER_EXTENSIONS.has(ext)
  const res = await payload
    .find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { equals: String(f.id) } }, { analyzer: { equals: analyzer } }] },
      select: { data: true, error: true },
      limit: 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  const row = res?.docs[0] as { data?: unknown; error?: string | null } | undefined
  if (!row || row.error || !row.data || typeof row.data !== 'object') return false
  return isPosterMetaEligible(ext, row.data as Record<string, unknown>)
}

/**
 * Computes the poster cache hex for a candidate. For engine scene/material/shader files
 * (Godot and Unity), folds in sorted SHA-256 checksums of resolved `file-references` dependencies
 * so editing a texture, shader, include, or sub-scene automatically invalidates the cached poster.
 */
export async function posterHexForCandidate(payload: Payload, f: PosterCandidate): Promise<string | null> {
  const baseHex = eligibleBaseHex(f)
  if (!baseHex) return null
  const ext = (f.ext ?? '').toLowerCase()
  if (!(ext in POSTER_ENGINE_ANALYZER)) return baseHex
  const uses = await usesOf(payload, String(f.id), { limit: 64 }).catch(() => [])
  const depIds = [...new Set(uses.filter((u) => POSTER_DEP_REF_KINDS.has(u.kind) && u.target?.status === 'present').map((u) => u.target!.id))]
  if (depIds.length === 0) return baseHex
  const depsRes = await payload
    .find({
      collection: 'files',
      where: { id: { in: depIds } },
      select: { checksum: true },
      limit: depIds.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  const depHashes = (depsRes?.docs ?? [])
    .map((d) => String((d as { checksum?: unknown }).checksum ?? ''))
    .filter(Boolean)
    .sort()
  if (depHashes.length === 0) return baseHex
  return createHash('sha256').update(baseHex).update('\0').update(depHashes.join('\0')).digest('hex')
}

const POSTER_POLICY_TTL_MS = 60_000
const POSTER_POLICY_MAX_CACHE = 20_000
const G_POLICY = globalThis as unknown as {
  __ggPosterPolicyCache?: Map<string, { at: number; posterable: boolean; hex: string | null }>
}
const policyCache = () => (G_POLICY.__ggPosterPolicyCache ??= new Map())

/** Clears the bounded TTL cache for poster eligibility and composite hex resolution. */
export function clearPosterPolicyCache(): void {
  policyCache().clear()
}

export interface ResolvedPosterCandidate {
  posterable: boolean
  hex: string | null
}

/**
 * Batched page-level eligibility + composite cache-hex resolver for `/runtime/posters/pending`.
 * Uses a bounded TTL cache keyed by `${id}:${baseHex}` and collapses uncached engine candidates
 * into at most 1 `file-metadata` query + 1 `outgoingForMany` call + 1 dependency `files` query.
 */
export async function resolvePosterPage(
  payload: Payload,
  candidates: readonly PosterCandidate[],
): Promise<Map<string, ResolvedPosterCandidate>> {
  const out = new Map<string, ResolvedPosterCandidate>()
  if (candidates.length === 0) return out
  const cache = policyCache()
  const now = Date.now()
  if (cache.size > POSTER_POLICY_MAX_CACHE) cache.clear()

  const uncachedEngine: { f: PosterCandidate; idStr: string; ext: string; baseHex: string; analyzer: string }[] = []
  for (const f of candidates) {
    const idStr = String(f.id)
    const baseHex = eligibleBaseHex(f)
    if (!baseHex) {
      out.set(idStr, { posterable: false, hex: null })
      continue
    }
    const ext = (f.ext ?? '').toLowerCase()
    const analyzer = POSTER_ENGINE_ANALYZER[ext]
    if (!analyzer) {
      out.set(idStr, { posterable: POSTER_EXTENSIONS.has(ext), hex: baseHex })
      continue
    }
    const cacheKey = `${idStr}:${baseHex}`
    const hit = cache.get(cacheKey)
    if (hit && now - hit.at < POSTER_POLICY_TTL_MS) {
      out.set(idStr, { posterable: hit.posterable, hex: hit.hex })
      continue
    }
    uncachedEngine.push({ f, idStr, ext, baseHex, analyzer })
  }

  if (uncachedEngine.length === 0) return out

  // 1. Batch fetch file-metadata for all uncached engine candidates in the page.
  const engineIds = [...new Set(uncachedEngine.map((c) => c.idStr))]
  const analyzers = [...new Set(uncachedEngine.map((c) => c.analyzer))]
  const metaRes = await payload
    .find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { in: engineIds } }, { analyzer: { in: analyzers } }] },
      select: { fileRecordId: true, analyzer: true, data: true, error: true },
      limit: Math.max(engineIds.length * analyzers.length, engineIds.length),
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  const metaByKey = new Map<string, { data?: unknown; error?: string | null }>()
  for (const doc of metaRes?.docs ?? []) {
    const row = doc as { fileRecordId?: unknown; analyzer?: unknown; data?: unknown; error?: string | null }
    metaByKey.set(`${String(row.fileRecordId)}:${String(row.analyzer)}`, row)
  }

  const eligibleEngine: typeof uncachedEngine = []
  for (const entry of uncachedEngine) {
    const row = metaByKey.get(`${entry.idStr}:${entry.analyzer}`)
    const ok =
      Boolean(row && !row.error && row.data && typeof row.data === 'object') &&
      isPosterMetaEligible(entry.ext, row!.data as Record<string, unknown>)
    if (!ok) {
      cache.set(`${entry.idStr}:${entry.baseHex}`, { at: now, posterable: false, hex: null })
      out.set(entry.idStr, { posterable: false, hex: null })
      continue
    }
    eligibleEngine.push(entry)
  }

  if (eligibleEngine.length === 0) return out

  // 2. Batch fetch outgoing references for all eligible engine candidates.
  const refsBySource = await outgoingForMany(
    payload,
    eligibleEngine.map((e) => e.idStr),
  ).catch(() => new Map())

  const depIdsByFile = new Map<string, string[]>()
  const allDepIds = new Set<string>()
  for (const entry of eligibleEngine) {
    const rawRefs = (refsBySource.get(entry.idStr) ?? []) as { kind: string; targetFileId?: string | null }[]
    const depIds = [
      ...new Set(
        rawRefs
          .filter((r) => POSTER_DEP_REF_KINDS.has(r.kind) && r.targetFileId)
          .map((r) => String(r.targetFileId)),
      ),
    ].slice(0, 64)
    depIdsByFile.set(entry.idStr, depIds)
    for (const d of depIds) allDepIds.add(d)
  }

  // 3. Batch fetch dependency checksums (only present files).
  const checksumById = new Map<string, string>()
  const depList = [...allDepIds]
  for (let i = 0; i < depList.length; i += 400) {
    const chunk = depList.slice(i, i + 400)
    const depsRes = await payload
      .find({
        collection: 'files',
        where: { id: { in: chunk } },
        select: { checksum: true, status: true },
        limit: chunk.length,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    for (const d of depsRes?.docs ?? []) {
      const row = d as { id: string | number; status?: unknown; checksum?: unknown }
      if (row.status === 'present' && row.checksum) {
        checksumById.set(String(row.id), String(row.checksum))
      }
    }
  }

  for (const entry of eligibleEngine) {
    const depIds = depIdsByFile.get(entry.idStr) ?? []
    const depHashes = depIds
      .map((did) => checksumById.get(did) ?? '')
      .filter(Boolean)
      .sort()
    const hex =
      depHashes.length === 0
        ? entry.baseHex
        : createHash('sha256').update(entry.baseHex).update('\0').update(depHashes.join('\0')).digest('hex')
    cache.set(`${entry.idStr}:${entry.baseHex}`, { at: now, posterable: true, hex })
    out.set(entry.idStr, { posterable: true, hex })
  }

  return out
}
