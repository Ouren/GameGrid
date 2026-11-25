// STL analyzer (binary and ASCII): triangles and bounds. Bytes only through FileAccess.

import { scanStl } from '@/engine/mesh'

import { MESH_HIGH_POLY_TRIANGLES, MESH_MAX_BYTES } from './obj'
import type { AnalysisResult, Analyzer } from './types'

export const stlAnalyzer: Analyzer = {
  id: 'stl',
  version: 1,

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'stl'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, MESH_MAX_BYTES)
    if (signal?.aborted) throw new Error('STL analysis aborted')
    if (bytes.byteLength > MESH_MAX_BYTES) throw new Error('STL file exceeds the 512 MiB analysis cap')
    const s = scanStl(bytes)
    const tags = ['stl']
    if (s.triangles > MESH_HIGH_POLY_TRIANGLES) tags.push('high-poly')
    return { tags, metadata: { format: s.format, triangles: s.triangles, vertices: s.vertices, bounds: s.bounds } }
  },
}
