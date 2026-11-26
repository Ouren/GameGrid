/**
 * The texture contact sheet (docs/engines/quake.md §2.7): one page of tiles at a time, each with the
 * picture, name, pixel size and face count. Choosing one paints its faces in the 3D view; choosing it
 * again takes that away. The pictures are the ones the viewer has already decoded, drawn small into a
 * canvas of the tile: nothing is fetched or decoded again and no object URL is made. A texture
 * without a picture keeps its tile. Names are React text.
 */
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'

import type { ViewerScene } from '@/engine/quake/viewerScene'

import type { DecodedImage } from './loadTextures'
import { filterSheet, fitInside, highlightNote, sheetPage, sheetTextures, type SheetPage, type SheetTexture } from './textureSheet'
import { unusableButton } from './uiStyles'

const TILE = 64
const frame: CSSProperties = { width: TILE, height: TILE, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid #8888', borderRadius: 4 }
const errorTile: CSSProperties = { ...frame, border: '2px dashed #c92a2a', fontSize: '0.7rem', textAlign: 'center', lineHeight: 1.2 }

function sheetSummary(page: SheetPage, matches: number, all: number): string {
  if (matches === 0) return all === 0 ? 'This map has no textures.' : 'No texture matches the filter.'
  return matches === 1 ? '1 texture shown.' : `Textures ${page.from} to ${page.to} of ${matches}.`
}

const WITHOUT: Record<Exclude<SheetTexture['state'], 'picture'>, string> = {
  failed: 'No picture: not found or unreadable',
  'not-shown': 'No picture: its faces are drawn without one',
  placeholder: 'Not a texture: a placeholder for faces without one',
}

function Picture({ image }: { image: DecodedImage }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const size = fitInside(image.width, image.height, TILE)
    canvas.width = size.width
    canvas.height = size.height
    try {
      canvas.getContext('2d')?.drawImage(image as unknown as CanvasImageSource, 0, 0, size.width, size.height)
    } catch {
      // A picture the viewer has just closed: the viewer is going away.
    }
    return () => {
      canvas.width = 0
    }
  }, [image])
  return <canvas ref={ref} aria-hidden="true" data-testid="quake-texture-picture" />
}

/** `mark` is said on the chosen tile only. */
function Tile({ texture, image, mark, onChoose }: { texture: SheetTexture; image: DecodedImage | undefined; mark: 'highlighted' | 'chosen' | null; onChoose: () => void }) {
  const chosen = mark !== null
  return (
    <li style={{ display: 'flex' }}>
      <button
        type="button"
        data-testid="quake-texture"
        data-state={texture.state}
        aria-pressed={chosen}
        onClick={onChoose}
        title="Show its faces in the 3D view; choose it again to stop"
        style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left', padding: 6, borderRadius: 6, border: chosen ? '3px solid #1c7ed6' : '1px solid #8886', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
      >
        {texture.state === 'picture' && image ? (
          <span style={frame}>
            <Picture image={image} />
          </span>
        ) : (
          <span style={texture.state === 'failed' ? errorTile : { ...frame, fontSize: '0.7rem' }} aria-hidden="true">
            {texture.state === 'failed' ? '✕ no picture' : '–'}
          </span>
        )}
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <span style={{ display: 'block', fontWeight: 700 }}>{texture.name || '(no name)'}</span>
          <span style={{ display: 'block', fontSize: '0.85rem' }}>{texture.size ? `${texture.size.width} × ${texture.size.height} px` : WITHOUT[texture.state as keyof typeof WITHOUT]}</span>
          <span style={{ display: 'block', fontSize: '0.85rem' }}>
            {texture.faces.toLocaleString('en-US')} {texture.faces === 1 ? 'face' : 'faces'}
            {mark ? `, ${mark}` : ''}
          </span>
        </span>
      </button>
    </li>
  )
}

interface Props {
  scene: ViewerScene
  images: ReadonlyMap<string, DecodedImage>
  /** The highlighted texture's index in the scene, or null. */
  selected: number | null
  onSelect: (index: number | null) => void
  showTools: boolean
  showSky: boolean
  /** The map lists WAD files, whose textures are not on the sheet. */
  hasWads: boolean
}

function Sheet({ scene, images, selected, onSelect, showTools, showSky, hasWads }: Props) {
  const filterBoxRef = useRef<HTMLInputElement>(null)
  const [filter, setFilter] = useState('')
  const [wanted, setWanted] = useState(0)
  const filterId = useId()
  const all = useMemo(() => sheetTextures(scene, images), [scene, images])
  const applied = useDeferredValue(filter)
  const matches = useMemo(() => filterSheet(all, applied), [all, applied])
  const page = sheetPage(matches, wanted)
  const chosen = selected === null ? null : (all.find((t) => t.index === selected) ?? null)
  const note = chosen ? highlightNote(chosen, { showTools, showSky }) : null
  // Not "disabled": a button that disables itself would drop the keyboard focus.
  const turn = (to: number) => {
    if (to >= 0 && to < page.pages) setWanted(to)
  }

  return (
    <>
      <label htmlFor={filterId} style={{ marginRight: 6 }}>
        Filter by name
      </label>
      <input
        id={filterId}
        type="search"
        ref={filterBoxRef}
          data-testid="quake-texture-filter"
        maxLength={200}
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value)
          setWanted(0)
        }}
      />
      <p role="status" data-testid="quake-texture-count" style={{ margin: '4px 0' }}>
        {sheetSummary(page, matches.length, all.length)}
      </p>
      {hasWads && <p style={{ margin: '4px 0' }}>Textures inside WAD files are not shown yet.</p>}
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
      <ul key={`${page.page}:${applied}`} style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 420, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6 }}>
        {page.shown.map((texture) => {
          const source = scene.textures[texture.index]!.source
          const mark = selected !== texture.index ? null : note === null ? 'highlighted' : 'chosen'
          return <Tile key={texture.index} texture={texture} image={source === null ? undefined : images.get(source)} mark={mark} onChoose={() => onSelect(selected === texture.index ? null : texture.index)} />
        })}
      </ul>
      {page.pages > 1 && (
        <div role="group" aria-label="Texture pages" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
          <button type="button" data-testid="quake-texture-previous" aria-disabled={page.page === 0} style={page.page === 0 ? unusableButton : undefined} onClick={() => turn(page.page - 1)}>
            Previous page
          </button>
          <span>
            Page {page.page + 1} of {page.pages}
          </span>
          <button type="button" data-testid="quake-texture-next" aria-disabled={page.page === page.pages - 1} style={page.page === page.pages - 1 ? unusableButton : undefined} onClick={() => turn(page.page + 1)}>
            Next page
          </button>
        </div>
      )}
    </>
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
