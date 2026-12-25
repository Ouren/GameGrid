/**
 * 3D poster thumbnails (B5): cache key and the descriptor a job hands to the hidden-window page.
 * Pure data, no three.js. The poster is rendered by `PosterRenderer` (src/components/preview) and
 * stored by File IO under the key below; it is never written inside a user folder.
 */
import type { GodotShaderSource, MaterialSource, ModelSource, PreviewSource, Scene3dSource } from './types'

export const POSTER_SIZE = 512
/** Hard limit for one poster render in the hidden window (model load + render + encode). */
export const POSTER_TIMEOUT_MS = 60_000
/** Tighter limit for shader poster renders (guards against expensive fragment loops). */
export const SHADER_POSTER_TIMEOUT_MS = 10_000

export type PosterableSource = ModelSource | MaterialSource | Scene3dSource | GodotShaderSource

/** `thumbnails/<checksum>-poster-512.webp`, agreed with File IO. Returns null for a checksum that is not hex. */
export function posterCacheKey(checksum: string, size: number = POSTER_SIZE): string | null {
  if (!/^[0-9a-f]{16,128}$/i.test(checksum)) return null
  if (!Number.isInteger(size) || size < 16 || size > 4096) return null
  return `thumbnails/${checksum.toLowerCase()}-poster-${size}.webp`
}

/** True for 3D model files handled by MeshViewer. */
export function isModelSource(source: PreviewSource): source is ModelSource {
  return (
    source.kind === 'mesh' ||
    source.kind === 'fbx' ||
    source.kind === 'obj' ||
    source.kind === 'stl' ||
    source.kind === 'ply' ||
    source.kind === 'dae' ||
    source.kind === 'vox' ||
    source.kind === 'bbmodel' ||
    source.kind === 'usd'
  )
}

/** True for sources that can render a 3D, material, or shader poster thumbnail in the hidden window. */
export function isPosterable(source: PreviewSource): source is PosterableSource {
  if (isModelSource(source)) return true
  if (source.kind === 'material') return true
  if (source.kind === 'scene-3d' && source.nodes.length > 0) return true
  if (source.kind === 'godot-shader' && source.compatibility !== 'unsupported') return true
  return false
}

/** What the hidden page publishes on its root element: `data-poster-state`. */
export type PosterState = 'rendering' | 'done' | 'error'
