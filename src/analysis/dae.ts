// COLLADA (.dae) analyzer: our own XML scanner (src/engine/mesh/dae.ts) plus the images it names.
// All bytes come through FileAccess; no fs. Image references are untrusted URIs: `file:` URIs and
// absolute paths are looked up by base name only, every lookup goes through resolveSiblings (which
// refuses anything outside the source root), and an unresolved image is recorded as null.

import { scanDae } from '@/engine/mesh'

import './3dKinds'
import { resolveRelativeTargetPath } from './3dKinds'
import { FALLBACK_DIRS, MESH_HIGH_POLY_TRIANGLES } from './obj'
import type { AnalysisResult, Analyzer, ReferenceOut } from './types'

/** Largest .dae read (the text is decoded whole; V8 strings stop near 512 M characters). */
export const DAE_MAX_BYTES = 256 * 1024 * 1024
const MAX_TEXTURE_RESOLVES = 200

type Id = string | number
type Ref = { ref: string; fileRecordId: Id | null; viaBasename?: true }

const OTHER_SCHEME = /^[a-z][a-z0-9+.-]+:/i // http:, data:, ... (a single letter is a Windows drive)

/**
 * Where an image reference may be found: the path as written (when it is relative, `asWritten`), then
 * its base name in the usual texture folders. No candidates when it can never resolve (http:, data:, ...).
 */
export function daeImageCandidates(raw: string): { candidates: string[]; asWritten: boolean } {
  let t = raw.trim()
  const file = /^file:(?:\/\/[^/]*)?(\/.*)?$/i.exec(t)
  let absolute = false
  if (file) {
    t = file[1] ?? ''
    absolute = true
  } else if (OTHER_SCHEME.test(t)) return { candidates: [], asWritten: false }
  try {
    t = decodeURIComponent(t)
  } catch {
    // not percent-encoded after all: keep it as written
  }
  t = t.replace(/\\/g, '/')
  if (/^[a-z]:\//i.test(t) || t.startsWith('/')) absolute = true
  const base = t.split('/').filter(Boolean).pop() ?? ''
  if (!base || base === '.' || base === '..') return { candidates: [], asWritten: false }
  const fallbacks = FALLBACK_DIRS.map((dir) => dir + base)
  if (absolute) return { candidates: fallbacks, asWritten: false }
  const written = t.replace(/^(\.\/)+/, '')
  return { candidates: [written, ...fallbacks.filter((f) => f !== written)], asWritten: true }
}

export const daeAnalyzer: Analyzer = {
  id: 'dae',
  version: 2,
  exts: ['dae'],

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'dae'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, DAE_MAX_BYTES)
    if (signal?.aborted) throw new Error('DAE analysis aborted')
    if (bytes.byteLength > DAE_MAX_BYTES) throw new Error('DAE file exceeds the 256 MiB analysis cap')
    const scan = scanDae(bytes)
    if (signal?.aborted) throw new Error('DAE analysis aborted')

    // Every candidate of every image in one batched lookup; each image takes its first hit, in order.
    const refs = scan.images.slice(0, MAX_TEXTURE_RESOLVES)
    const found = refs.map(daeImageCandidates)
    const flat = found.flatMap((f) => f.candidates)
    const docs = flat.length ? await access.resolveSiblings(file.id, flat) : []
    let at = 0
    const references: ReferenceOut[] = []
    const seenPaths = new Set<string>()
    const textures: Ref[] = refs.map((ref, i) => {
      const { candidates, asWritten } = found[i]
      const mine = docs.slice(at, at + candidates.length)
      at += candidates.length
      const hit = mine.findIndex((x) => x !== null)
      if (hit < 0) {
        const fallbackPath = resolveRelativeTargetPath(file.relPath, ref)
        if (fallbackPath && !seenPaths.has(fallbackPath)) {
          seenPaths.add(fallbackPath)
          references.push({ kind: 'texture', targetPath: fallbackPath })
        }
        return { ref, fileRecordId: null }
      }
      const matched = mine[hit]!
      const targetPath = (matched as { relPath?: string }).relPath ?? resolveRelativeTargetPath(file.relPath, candidates[hit]!)
      if (targetPath && !seenPaths.has(targetPath)) {
        seenPaths.add(targetPath)
        references.push({ kind: 'texture', targetPath })
      }
      return hit === 0 && asWritten ? { ref, fileRecordId: matched.id } : { ref, fileRecordId: matched.id, viaBasename: true }
    })

    const tags = ['collada']
    if (textures.some((t) => t.fileRecordId !== null) || scan.embeddedImages > 0) tags.push('textured')
    if (textures.some((t) => t.fileRecordId === null)) tags.push('missing-textures')
    if (scan.channels > 0) tags.push('animated')
    if (scan.skins > 0) tags.push('skinned')
    if (scan.morphTargets > 0 || scan.morphs > 0) tags.push('morph-targets')
    if (scan.triangles > MESH_HIGH_POLY_TRIANGLES) tags.push('high-poly')

    return {
      tags,
      metadata: {
        version: scan.version,
        authoringTool: scan.authoringTool,
        upAxis: scan.upAxis,
        unitMeter: scan.unit?.meter ?? null,
        unitName: scan.unit?.name ?? null,
        geometries: scan.geometries,
        meshes: scan.meshes,
        primitives: scan.primitives,
        vertices: scan.vertices,
        triangles: scan.triangles,
        materials: scan.materials,
        materialNames: scan.materialNames,
        effects: scan.effects,
        textures,
        embeddedImages: scan.embeddedImages,
        controllers: scan.controllers,
        skins: scan.skins,
        joints: scan.joints,
        morphTargets: scan.morphTargets,
        animations: scan.animations,
        animationChannels: scan.channels,
        animationNames: scan.clips,
        nodes: scan.nodes,
        cameras: scan.cameras,
        lights: scan.lights,
        // Min/max of every mesh's positions, mesh-local: node transforms and the unit are not applied.
        bounds: scan.bounds,
      },
      references,
    }
  },
}
