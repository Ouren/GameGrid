import { Badge } from '@mantine/core'
import React from 'react'

import type { Highlight } from '@/model/highlightSchema'

/** Plain text marks (not images). Each rule always shows its icon, its word and its colour. */
export const HIGHLIGHT_GLYPH: Record<Highlight['icon'], string> = { alert: '!', warn: '▲', info: 'i', check: '✓', star: '★' }

/** Icon + word + colour for a file that matched a highlight rule, so colour is never the only signal. */
export function HighlightBadge({ h }: { h: Pick<Highlight, 'icon' | 'word' | 'color' | 'name'> }) {
  return (
    <Badge variant="light" color={h.color} data-testid="highlight-badge" data-icon={h.icon} data-color={h.color} aria-label={`Highlight: ${h.word}`} title={h.name}>
      <span aria-hidden="true">{HIGHLIGHT_GLYPH[h.icon]}</span> {h.word}
    </Badge>
  )
}
