/**
 * The map's texture contact sheet (docs/engines/quake.md §2.7): every texture of the map, those from
 * WAD files with the WAD they came from (tiles and pages: SheetParts.tsx). Choosing one paints its
 * faces in the 3D view; choosing it again takes that away. What could not be had from the WAD files
 * is said above the tiles. Names are React text.
 */
import { useMemo, useRef, useState } from 'react'

import type { ViewerScene } from '@/engine/quake/viewerScene'

import type { DecodedImage } from './loadTextures'
import { SheetTiles } from './SheetParts'
import { highlightNote, sheetTextures } from './textureSheet'
import { WadNoteList } from './WadNoteList'
import type { WadNote } from './wadNotes'

interface Props {
  scene: ViewerScene
  images: ReadonlyMap<string, DecodedImage>
  /** The highlighted texture's index in the scene, or null. */
  selected: number | null
  onSelect: (index: number | null) => void
  showTools: boolean
  showSky: boolean
  /** The WAD of each picture that came from one, by the picture's source name. */
  origins?: ReadonlyMap<string, string>
  /** WADs that are missing, were not searched or could not be read. */
  wadNotes?: readonly WadNote[]
}

function Sheet({ scene, images, selected, onSelect, showTools, showSky, origins, wadNotes = [] }: Props) {
  const filterBoxRef = useRef<HTMLInputElement>(null)
  const all = useMemo(() => sheetTextures(scene, images, origins), [scene, images, origins])
  const chosen = selected === null ? null : (all.find((t) => t.index === selected) ?? null)
  const note = chosen ? highlightNote(chosen, { showTools, showSky }) : null

  return (
    <SheetTiles
      list={all}
      empty="This map has no textures."
      filterRef={filterBoxRef}
      imageOf={(texture) => {
        const source = scene.textures[texture.index]!.source
        return source === null ? undefined : images.get(source)
      }}
      markOf={(texture) => (selected !== texture.index ? null : note === null ? 'highlighted' : 'chosen')}
      onChoose={(texture) => onSelect(selected === texture.index ? null : texture.index)}
    >
      <WadNoteList notes={wadNotes} />
      {/* Always there: a region that appears together with its words is not read out. */}
      <p role="status" data-testid="quake-texture-chosen" style={{ margin: chosen ? '4px 0' : 0, overflowWrap: 'anywhere' }}>
        {chosen && `Chosen: ${chosen.name || '(no name)'}. ${note ?? 'Its faces are shown in one bright colour in the 3D view; faces in switched-off layers stay hidden.'}`}
      </p>
      {chosen && (
        <button
          type="button"
          data-testid="quake-texture-clear"
          style={{ marginBottom: 4 }}
          onClick={() => {
            // The button goes away with the choice: the focus must not go with it.
            filterBoxRef.current?.focus()
            onSelect(null)
          }}
        >
          {note === null ? 'Stop highlighting' : 'Clear choice'}
        </button>
      )}
    </SheetTiles>
  )
}

/** The tiles are made only once the panel has been opened. */
export function TextureSheetPanel(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <details data-testid="quake-textures" style={{ marginTop: 8 }} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={{ fontWeight: 700, cursor: 'pointer' }}>Textures</summary>
      {/* Closed, the tiles and their pictures are gone. The chosen texture stays highlighted. */}
      {open && <Sheet {...props} />}
    </details>
  )
}
