// Wavefront Material Library (.mtl) analyzer: extracts material count and resolves texture
// references into the reference store via FileAccess (no fs, read-only).
import { scanMtl } from '@/engine/mesh'

import { FALLBACK_DIRS, MTL_MAX_BYTES } from './obj'
import { resolveRelativeTargetPath } from './relativePath'
import type { AnalysisResult, Analyzer, ReferenceOut } from './types'

const SCHEME = /^[a-z][a-z0-9+.-]+:/i
const MAX_TEXTURE_RESOLVES = 200

function basename(ref: string): string {
  const parts = ref.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

export const mtlAnalyzer: Analyzer = {
  id: 'mtl',
  version: 2,
  exts: ['mtl'],

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'mtl'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, MTL_MAX_BYTES)
    if (signal?.aborted) throw new Error('MTL analysis aborted')
    if (bytes.byteLength > MTL_MAX_BYTES) throw new Error('MTL file exceeds the 32 MiB analysis cap')

    const scan = scanMtl(bytes)
    const refs = scan.textures.slice(0, MAX_TEXTURE_RESOLVES)
    const candidates = refs.map((t) => {
      const clean = t.replace(/\\/g, '/')
      const base = SCHEME.test(clean) ? '' : basename(clean)
      return [clean, ...(base ? FALLBACK_DIRS.map((dir) => dir + base) : [])]
    })
    const docs = candidates.length ? await access.resolveSiblings(file.id, candidates.flat()) : []

    let at = 0
    const textures: { ref: string; fileRecordId: string | number | null; viaBasename?: true }[] = []
    const references: ReferenceOut[] = []
    const seenPaths = new Set<string>()

    refs.forEach((rawRef, i) => {
      const list = candidates[i]!
      const mine = docs.slice(at, at + list.length)
      at += list.length
      const hitIdx = mine.findIndex((d) => d !== null)
      const hitDoc = hitIdx >= 0 ? mine[hitIdx]! : null
      if (!hitDoc) {
        textures.push({ ref: rawRef, fileRecordId: null })
        const rel = resolveRelativeTargetPath(file.relPath, rawRef)
        if (rel && !seenPaths.has(rel)) {
          seenPaths.add(rel)
          references.push({ kind: 'texture', targetPath: rel })
        }
        return
      }
      textures.push(hitIdx === 0 ? { ref: rawRef, fileRecordId: hitDoc.id } : { ref: rawRef, fileRecordId: hitDoc.id, viaBasename: true })
      const targetPath = typeof hitDoc.relPath === 'string' && hitDoc.relPath ? hitDoc.relPath : resolveRelativeTargetPath(file.relPath, list[hitIdx]!)
      if (targetPath && !seenPaths.has(targetPath)) {
        seenPaths.add(targetPath)
        references.push({ kind: 'texture', targetPath })
      }
    })

    const tags = ['mtl', 'material']
    if (textures.some((t) => t.fileRecordId !== null)) tags.push('textured')
    if (textures.some((t) => t.fileRecordId === null)) tags.push('missing-textures')

    return {
      tags,
      metadata: {
        materials: scan.materials,
        textures,
        materialDefs: scan.materialDefs,
      },
      references,
    }
  },
}
