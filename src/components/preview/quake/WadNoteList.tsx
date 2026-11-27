/** What is said about the WAD files and the palette (wadNotes.ts). React text and plain links only. */
import type { PaletteMessage, WadNote } from './wadNotes'

export function WadNoteList({ notes }: { notes: readonly WadNote[] }) {
  if (notes.length === 0) return null
  return (
    <ul data-testid="quake-wad-notes" style={{ margin: '4px 0', paddingLeft: 18, overflowWrap: 'anywhere' }}>
      {notes.map((note, i) => (
        <li key={i} data-notice={note.key}>
          {note.text}
        </li>
      ))}
    </ul>
  )
}

/**
 * The palette's banner, or its quiet line, above the pictures. Not a live region: it is there from the
 * start. The links are plain anchors: the other page is loaded afresh. What browser Back then shows is
 * checked in the packaged app (tests/e2e/quake-palette.e2e.spec.ts).
 */
export function PaletteBanner({ message }: { message: PaletteMessage | null }) {
  if (message === null) return null
  const parts = message.parts.map((part, i) =>
    typeof part === 'string' ? (
      part
    ) : (
      <a key={i} className="gg-link" href={part.href}>
        {part.text}
      </a>
    ),
  )
  if (message.kind === 'line') {
    return (
      <p data-testid="quake-palette-line" style={{ margin: '0 0 8px', overflowWrap: 'anywhere' }}>
        {parts}
      </p>
    )
  }
  return (
    <p role="note" data-testid="quake-palette-banner" style={{ margin: '0 0 8px', padding: '8px 12px', border: '2px solid #e8590c', borderRadius: 6, overflowWrap: 'anywhere' }}>
      {parts}
    </p>
  )
}
