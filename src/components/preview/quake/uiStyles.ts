/** Small styles that several parts of the .map viewer share. */
import type { CSSProperties } from 'react'

/** A slider as wide as its column. A range input has 2px side margins of its own, which would stick out. */
export const fullWidthSlider: CSSProperties = { width: '100%', margin: '2px 0' }

/** A page button that cannot be used must not look as if it could. Its focus ring keeps its full strength. */
export const unusableButton: CSSProperties = { color: 'GrayText', borderColor: 'GrayText', cursor: 'default' }
