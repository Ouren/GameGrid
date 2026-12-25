/** Clean-room Blockbench (`.bbmodel`) bounded metadata analyzer. Never touches `fs`. */
import { BBMODEL_LIMITS, scanBbmodel } from '@/engine/mesh/bbmodel'

import { resolveRelativeTargetPath } from './relativePath'
import type { Analyzer, ReferenceOut } from './types'

const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

export const bbmodelAnalyzer: Analyzer = {
  id: 'bbmodel',
  version: 1,
  exts: ['bbmodel'],
  accepts: (file) => extOf(file.ext) === 'bbmodel',
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, BBMODEL_LIMITS.maxBytes)
    signal?.throwIfAborted()
    const scan = scanBbmodel(bytes)

    const references: ReferenceOut[] = []
    const seenRefs = new Set<string>()
    for (const relTex of scan.externalTextures) {
      signal?.throwIfAborted()
      const sibling = await access.resolveSibling(file.id, relTex).catch(() => null)
      const targetPath = sibling?.relPath ?? resolveRelativeTargetPath(file.relPath, relTex)
      if (targetPath && !seenRefs.has(targetPath)) {
        seenRefs.add(targetPath)
        references.push({ kind: 'texture', targetPath })
      }
    }

    const tags = ['bbmodel', 'voxel']
    if (scan.textures > 0) tags.push('textured')
    if (scan.animations > 0) tags.push('animated')

    return {
      tags,
      metadata: {
        ...(scan.formatVersion ? { formatVersion: scan.formatVersion } : {}),
        ...(scan.modelFormat ? { modelFormat: scan.modelFormat } : {}),
        boxUv: scan.boxUv,
        ...(scan.name ? { name: scan.name } : {}),
        resolution: scan.resolution,
        cubes: scan.cubes,
        meshes: scan.meshes,
        elements: scan.elements,
        groups: scan.groups,
        textures: scan.textures,
        embeddedTextures: scan.embeddedTextures,
        animations: scan.animations,
        animationNames: scan.animationNames,
        bounds: scan.bounds,
      },
      ...(references.length ? { references } : {}),
    }
  },
}
