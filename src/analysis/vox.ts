/** MagicaVoxel (`.vox`) bounded metadata analyzer. Never touches `fs`. */
import { scanVox, VOX_LIMITS } from '@/engine/mesh/vox'

import type { Analyzer } from './types'

const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

export const voxAnalyzer: Analyzer = {
  id: 'vox',
  version: 1,
  exts: ['vox'],
  accepts: (file) => extOf(file.ext) === 'vox',
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, VOX_LIMITS.maxBytes)
    signal?.throwIfAborted()
    const scan = scanVox(bytes)
    const tags = ['vox', 'voxel']
    if (scan.models > 1) tags.push('multi-model')
    if (scan.customPalette) tags.push('custom-palette')
    return {
      tags,
      metadata: {
        version: scan.version,
        models: scan.models,
        voxels: scan.voxels,
        dimensions: scan.dimensions,
        customPalette: scan.customPalette,
        paletteColors: scan.paletteColors,
        sceneNodes: scan.sceneNodes,
        layers: scan.layers,
      },
    }
  },
}
