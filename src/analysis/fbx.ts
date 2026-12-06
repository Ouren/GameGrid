// FBX analyzer (contract docs/contracts/fbx-support.md §2). Reads the whole file through
// FileAccess (no fs, no paths) and runs our own binary-FBX scanner. ASCII or malformed files throw
// EngineParseError, which the runner records as an analysis error row. Never uses the Autodesk
// FBX SDK. No thumbnail.

import { capText } from '@/engine/limits'
import { offloadFbxScan } from '@/jobs/offload'

import './3dKinds'
import { resolveRelativeTargetPath } from './3dKinds'
import { FALLBACK_DIRS } from './obj'
import type { AnalysisResult, Analyzer, ReferenceOut } from './types'

export const FBX_MAX_BYTES = 400 * 1024 * 1024
export const FBX_HIGH_POLY_TRIANGLES = 100_000
const SCHEME = /^[a-z][a-z0-9+.-]+:/i
const basename = (ref: string) => ref.split(/[\\/]+/).filter(Boolean).pop() ?? ''

export const fbxAnalyzer: Analyzer = {
  id: 'fbx',
  version: 2,
  exts: ['fbx'],

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'fbx'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, FBX_MAX_BYTES)
    if (signal?.aborted) throw new Error('FBX analysis aborted')
    if (bytes.byteLength > FBX_MAX_BYTES) throw new Error('FBX file exceeds the 400 MiB analysis cap')
    // The scan runs on a worker thread when GG_WORKER_DIR is set (in-thread otherwise). The buffer may
    // be transferred, so `bytes` is not used after this call. Errors keep their name (EngineParseError).
    const s = await offloadFbxScan(bytes, signal)
    if (signal?.aborted) throw new Error('FBX analysis aborted')

    const rawPaths = (s.texturePaths ?? []).slice(0, 200)
    const candidates = rawPaths.map((t) => {
      const clean = t.replace(/\\/g, '/')
      const base = SCHEME.test(clean) ? '' : basename(clean)
      return [clean, ...(base ? FALLBACK_DIRS.map((dir) => dir + base) : [])]
    })
    const docs = candidates.length ? await access.resolveSiblings(file.id, candidates.flat()) : []
    const references: ReferenceOut[] = []
    const seenRefs = new Set<string>()
    let at = 0
    rawPaths.forEach((rawRef, i) => {
      const list = candidates[i]!
      const mine = docs.slice(at, at + list.length)
      at += list.length
      const hitIdx = mine.findIndex((d) => d !== null)
      const hitDoc = hitIdx >= 0 ? mine[hitIdx]! : null
      const targetPath = hitDoc?.relPath ?? resolveRelativeTargetPath(file.relPath, hitIdx >= 0 ? list[hitIdx]! : rawRef)
      if (targetPath && !seenRefs.has(targetPath)) {
        seenRefs.add(targetPath)
        references.push({ kind: 'texture', targetPath })
      }
    })

    const tags = ['fbx']
    if (s.animations > 0) tags.push('animated')
    if (s.skins > 0) tags.push('skinned')
    if (s.blendShapeChannels > 0) tags.push('morph-targets')
    if (s.textures > 0 || references.length > 0) tags.push('textured')
    if (s.triangles > FBX_HIGH_POLY_TRIANGLES) tags.push('high-poly')

    return {
      tags,
      metadata: {
        fbxVersion: s.version,
        animations: s.animations,
        animationNames: s.animationNames.slice(0, 100).map(capText),
        skins: s.skins,
        bones: s.bones,
        boneMethod: s.boneMethod,
        morphTargets: s.blendShapeChannels,
        materials: s.materials,
        textures: s.textures,
        meshes: s.geometries,
        vertices: s.vertices,
        triangles: s.triangles,
        // Raw, mesh-local min/max of Vertices: node transforms and the unit scale are not applied.
        bounds: s.bounds,
        unitScaleCm: s.unitScaleCm,
        upAxis: s.upAxis,
        parser: 'gamegrid-fbx-scan',
      },
      references,
    }
  },
}
