/** What is said about the WAD files (wadNotes.ts), and the palette banner. React text only. */
import type { WadNote } from './wadNotes'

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

/** Over pictures in placeholder colours. Not a live region: it is there from the start. */
export function PaletteBanner({ text }: { text: string | null }) {
  if (text === null) return null
  return (
    <p role="note" data-testid="quake-palette-banner" style={{ margin: '0 0 8px', padding: '8px 12px', border: '2px solid #e8590c', borderRadius: 6 }}>
      {text}
    </p>
  )
}
