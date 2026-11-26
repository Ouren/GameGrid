/**
 * The parts of a texture contact sheet (docs/engines/quake.md §2.7), shared by a map's sheet and a
 * .wad's: the name filter, one page of tiles at a time and the page buttons. Each tile has the
 * picture, name, pixel size and, on a map, the face count. Pictures are the ones already decoded,
 * drawn small into a canvas of the tile: nothing is fetched or decoded again and no object URL is
 * made. A texture without a picture keeps its tile. Names are untrusted: React text only.
 */
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'

import type { DecodedImage } from './loadTextures'
import { filterSheet, fitInside, sheetPage, type SheetPage, type SheetTexture } from './textureSheet'
import { unusableButton } from './uiStyles'
import { isPixelImage, shrinkRgba } from './wadImages'

const TILE = 64
/** Shows through the see-through texels of a cut-out; an opaque picture covers it. */
const CHECKER: CSSProperties = { backgroundImage: 'repeating-conic-gradient(#8887 0% 25%, transparent 0% 50%)', backgroundSize: '8px 8px' }
const frame: CSSProperties = { width: TILE, height: TILE, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid #8888', borderRadius: 4 }
const errorTile: CSSProperties = { ...frame, border: '2px dashed #c92a2a', fontSize: '0.7rem', textAlign: 'center', lineHeight: 1.2 }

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
      const context = canvas.getContext('2d')
      // A WAD texture is bare pixels: shrunk by hand, so that no canvas of its full size is made.
      if (isPixelImage(image)) context?.putImageData(new ImageData(shrinkRgba(image.pixels, image.width, image.height, size.width, size.height), size.width, size.height), 0, 0)
      else context?.drawImage(image as unknown as CanvasImageSource, 0, 0, size.width, size.height)
    } catch {
      // A picture the viewer has just closed: the viewer is going away.
    }
    return () => {
      canvas.width = 0
    }
  }, [image])
  return <canvas ref={ref} aria-hidden="true" data-testid="quake-texture-picture" style={CHECKER} />
}

const line: CSSProperties = { display: 'block', fontSize: '0.85rem' }

interface TileProps {
  texture: SheetTexture
  image: DecodedImage | undefined
  /** Said on the chosen tile only. */
  mark: 'highlighted' | 'chosen' | null
  /** Without it the tile is not a button: there is no 3D view to show faces in. */
  onChoose?: () => void
}

function Tile({ texture, image, mark, onChoose }: TileProps) {
  const chosen = mark !== null
  const size = texture.size ? `${texture.size.width} × ${texture.size.height} px` : null
  const body = (
    <>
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
        <span style={line}>{size ?? (texture.note ? null : WITHOUT[texture.state as keyof typeof WITHOUT])}</span>
        {texture.faces !== null && (
          <span style={line}>
            {texture.faces.toLocaleString('en-US')} {texture.faces === 1 ? 'face' : 'faces'}
            {mark ? `, ${mark}` : ''}
          </span>
        )}
        {texture.from !== null && (
          <span style={line} data-testid="quake-texture-from">
            From {texture.from}
          </span>
        )}
        {texture.note && <span style={line}>{texture.note}</span>}
      </span>
    </>
  )
  const box: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left', padding: 6, borderRadius: 6, border: chosen ? '3px solid #1c7ed6' : '1px solid #8886' }
  return (
    <li style={{ display: 'flex' }}>
      {onChoose ? (
        <button type="button" data-testid="quake-texture" data-state={texture.state} aria-pressed={chosen} onClick={onChoose} title="Show its faces in the 3D view; choose it again to stop" style={{ ...box, background: 'transparent', color: 'inherit', cursor: 'pointer' }}>
          {body}
        </button>
      ) : (
        <div data-testid="quake-texture" data-state={texture.state} style={box}>
          {body}
        </div>
      )}
    </li>
  )
}

function sheetSummary(page: SheetPage, matches: number, all: number, empty: string): string {
  if (matches === 0) return all === 0 ? empty : 'No texture matches the filter.'
  return matches === 1 ? '1 texture shown.' : `Textures ${page.from} to ${page.to} of ${matches}.`
}

interface TilesProps {
  list: SheetTexture[]
  imageOf: (texture: SheetTexture) => DecodedImage | undefined
  /** Said when there is no texture at all. */
  empty: string
  markOf?: (texture: SheetTexture) => TileProps['mark']
  onChoose?: (texture: SheetTexture) => void
  filterRef?: RefObject<HTMLInputElement | null>
  /** Between the count and the tiles. */
  children?: ReactNode
}

export function SheetTiles({ list, imageOf, empty, markOf, onChoose, filterRef, children }: TilesProps) {
  const [filter, setFilter] = useState('')
  const [wanted, setWanted] = useState(0)
  const filterId = useId()
  const applied = useDeferredValue(filter)
  const matches = useMemo(() => filterSheet(list, applied), [list, applied])
  const page = sheetPage(matches, wanted)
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
        ref={filterRef}
        data-testid="quake-texture-filter"
        maxLength={200}
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value)
          setWanted(0)
        }}
      />
      <p role="status" data-testid="quake-texture-count" style={{ margin: '4px 0' }}>
        {sheetSummary(page, matches.length, list.length, empty)}
      </p>
      {children}
      <ul key={`${page.page}:${applied}`} aria-label="Textures" style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 420, overflow: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6 }}>
        {page.shown.map((texture) => (
          <Tile key={texture.index} texture={texture} image={imageOf(texture)} mark={markOf?.(texture) ?? null} onChoose={onChoose && (() => onChoose(texture))} />
        ))}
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
