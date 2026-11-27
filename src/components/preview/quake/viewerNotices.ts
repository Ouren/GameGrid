/** The sentences under the .map viewer, one for each kind of notice, with its count. Pure. */
import type { ViewerNoticeKind } from '@/engine/quake/viewerScene'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const VIEWER_NOTICES: Record<ViewerNoticeKind, (n: number) => string> = {
  'approximate-uv': (n) => `Texture alignment is approximate on ${plural(n, 'face')} in the Standard format.`,
  patches: (n) => `${plural(n, 'patch', 'patches')} not drawn.`,
  'brush-primitives': (n) => `${plural(n, 'brush primitive')} not drawn.`,
  'invalid-brushes': (n) => `${plural(n, 'invalid brush', 'invalid brushes')} not drawn.`,
  'partial-time': (n) => `Partial preview: reading the map took too long, so ${plural(n, 'brush is', 'brushes are')} not drawn.`,
  'partial-work': (n) => `Partial preview: the map is too complex, so ${plural(n, 'brush is', 'brushes are')} not drawn.`,
  'partial-vertices': (n) => `Partial preview: the map is too large, so ${plural(n, 'brush is', 'brushes are')} not drawn.`,
  outliers: (n) => `${plural(n, 'brush lies', 'brushes lie')} far from the rest of the level, and may be outside the view.`,
  'markers-truncated': (n) => `Too many point entities: ${n} ${n === 1 ? 'has' : 'have'} no marker.`,
}
