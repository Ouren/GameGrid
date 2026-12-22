/**
 * "Built into scene" and "Built from map" on a file page (docs/engines/quake.md §2.9). It only draws:
 * what to say is decided in src/preview/quakeLinks.ts. Used by the server page, and by
 * QuakeLinksLoader in the browser. Paths are React text.
 */
import Link from 'next/link'

import type { QuakeLinksView } from '@/preview/quakeLinks'

export function QuakeLinks({ view }: { view: QuakeLinksView }) {
  return (
    <section data-testid="quake-links" aria-label={view.heading}>
      <p style={{ margin: 0, fontWeight: 700 }}>{view.heading}</p>
      {view.links.length > 0 && (
        <ul style={{ margin: '4px 0', paddingLeft: 18, maxHeight: 160, overflow: 'auto', overflowWrap: 'anywhere' }}>
          {view.links.map((link) => (
            <li key={link.id}>
              <Link prefetch={false} className="gg-link" href={`/files/${link.id}`} data-testid="quake-link">
                {link.relPath}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {view.more > 0 && <p style={{ margin: '4px 0' }}>And {view.more} more.</p>}
      {view.notes.map((note) => (
        <p key={note} data-testid="quake-link-note" style={{ margin: '4px 0' }}>
          {note}
        </p>
      ))}
    </section>
  )
}
