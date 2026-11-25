/**
 * 3D poster thumbnails (B5): cache key and the descriptor a job hands to the hidden-window page.
 * Pure data, no three.js. The poster is rendered by `PosterRenderer` (src/components/preview) and
 * stored by File IO under the key below; it is never written inside a user folder.
 */
import type { ModelSource, PreviewSource } from './types'

export const POSTER_SIZE = 512
/** Hard limit for one poster render in the hidden window (model load + render + encode). */
export const POSTER_TIMEOUT_MS = 60_000

/** `thumbnails/<checksum>-poster-512.webp`, agreed with File IO. Returns null for a checksum that is not hex. */
export function posterCacheKey(checksum: string, size: number = POSTER_SIZE): string | null {
  if (!/^[0-9a-f]{16,128}$/i.test(checksum)) return null
  if (!Number.isInteger(size) || size < 16 || size > 4096) return null
  return `thumbnails/${checksum.toLowerCase()}-poster-${size}.webp`
}

/** Only these sources can have a 3D poster. */
export function isPosterable(source: PreviewSource): source is ModelSource {
  return source.kind === 'mesh' || source.kind === 'fbx' || source.kind === 'obj' || source.kind === 'stl' || source.kind === 'ply'
}

/** What the hidden page publishes on its root element: `data-poster-state`. */
export type PosterState = 'rendering' | 'done' | 'error'
