// PLY analyzer (ascii and binary): vertex and face counts, triangles, bounds. Bytes only through FileAccess.

import { scanPly } from '@/engine/mesh'

import { MESH_HIGH_POLY_TRIANGLES, MESH_MAX_BYTES } from './obj'
import type { AnalysisResult, Analyzer } from './types'

export const plyAnalyzer: Analyzer = {
  id: 'ply',
  version: 1,

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'ply'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    const bytes = await access.readBytes(file.id, MESH_MAX_BYTES)
    if (signal?.aborted) throw new Error('PLY analysis aborted')
    if (bytes.byteLength > MESH_MAX_BYTES) throw new Error('PLY file exceeds the 512 MiB analysis cap')
    const s = scanPly(bytes)
    const tags = ['ply']
    if (s.triangles > MESH_HIGH_POLY_TRIANGLES) tags.push('high-poly')
    return {
      tags,
      metadata: {
        format: s.format,
        elements: s.elements,
        vertices: s.vertices,
        faces: s.faces,
        triangles: s.triangles,
        bounds: s.bounds,
        hasColors: s.hasColors,
        hasNormals: s.hasNormals,
        hasUVs: s.hasUVs,
      },
    }
  },
}
