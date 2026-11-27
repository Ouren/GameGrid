/**
 * The texture contact sheet's model (docs/engines/quake.md §2.7): every texture of a map with its
 * faces, or every texture of a WAD, with what there is to show of its picture, the name filter and
 * the pages. Pure. At most one page of tiles is ever rendered.
 */
import { SURFACE, type Surface } from '@/engine/quake/geometryTypes'
import { TEXTURE_OVERFLOW_NAME } from '@/engine/quake/limits'
import { displayText } from '@/engine/quake/text'
import type { ViewerScene } from '@/engine/quake/viewerScene'
import type { WadSheet, WadSheetEntry } from '@/engine/quake/wadTextures'

import type { DecodedImage } from './loadTextures'
import { PixelImage } from './wadImages'

/** Tiles on one page. */
export const SHEET_PAGE = 48
/** Characters of a filter that count. */
const FILTER_CHARS = 200
const NO_TEXTURE = '__tb_empty'

/** The surfaces drawn with the texture's picture. */
const PICTURED: ReadonlySet<Surface> = new Set<Surface>([SURFACE.normal, SURFACE.moving, SURFACE.liquid, SURFACE.cutout])

export interface SheetTexture {
  /** In `ViewerScene.textures`, or the entry's place in the WAD. */
  index: number
  name: string
  /** Faces of the map file that use it; null on a WAD's sheet. */
  faces: number | null
  /** The WAD a map's picture came from; null for a loose image, and on a WAD's own sheet. */
  from: string | null
  /** On a WAD's sheet: why there is no picture, or that the name is held twice. */
  note?: string
  /**
   * 'failed': it should show a picture and none was found or it could not be used. 'not-shown': only
   * faces that never show a picture use it (or none that are drawn). 'placeholder': not a texture.
   */
  state: 'picture' | 'failed' | 'not-shown' | 'placeholder'
  /** The picture's pixels. */
  size: { width: number; height: number } | null
  /** It has a drawing batch of its own, so its faces can be told apart. */
  canHighlight: boolean
  /** All its drawn faces are of a class that can be switched off. */
  hiddenAs: 'tool' | 'sky' | null
}

type SheetScene = Pick<ViewerScene, 'textures' | 'batches'>

function surfacesOf(scene: SheetScene): Map<number, Set<Surface>> {
  const out = new Map<number, Set<Surface>>()
  for (const batch of scene.batches) {
    let set = out.get(batch.texture)
    if (!set) out.set(batch.texture, (set = new Set()))
    set.add(batch.surface)
  }
  return out
}

const order = new Intl.Collator('en', { numeric: true })

/** Every texture, by name. Made once for a map. `origins` names the WAD of a picture's source. */
export function sheetTextures(scene: SheetScene, images: ReadonlyMap<string, DecodedImage>, origins?: ReadonlyMap<string, string>): SheetTexture[] {
  const surfaces = surfacesOf(scene)
  const list = scene.textures.map((texture, index): SheetTexture => {
    const used = [...(surfaces.get(index) ?? [])]
    const placeholder = texture.name === TEXTURE_OVERFLOW_NAME || texture.name.toLowerCase() === NO_TEXTURE
    const image = !placeholder && texture.source !== null ? images.get(texture.source) : undefined
    const wanted = texture.source !== null || used.some((surface) => PICTURED.has(surface))
    const all = (...classes: Surface[]) => used.length > 0 && used.every((surface) => classes.includes(surface))
    return {
      index,
      name: texture.name,
      faces: texture.faces,
      from: image && texture.source !== null ? (origins?.get(texture.source) ?? null) : null,
      state: placeholder ? 'placeholder' : image ? 'picture' : wanted ? 'failed' : 'not-shown',
      size: image ? { width: image.width, height: image.height } : null,
      canHighlight: used.length > 0,
      hiddenAs: all(SURFACE.tool, SURFACE.trigger) ? 'tool' : all(SURFACE.sky) ? 'sky' : null,
    }
  })
  return list.sort(byName)
}

const byName = (a: SheetTexture, b: SheetTexture): number => order.compare(a.name, b.name) || a.index - b.index

const PROBLEMS: Record<NonNullable<WadSheetEntry['problem']>, string> = {
  bad: 'No picture: it could not be decoded',
  'over-budget': 'No picture: over the memory limit for textures',
  'not-read': 'Not read: reading stopped before it',
}
const DUPLICATE = 'This WAD holds the name more than once: a map gets the first'

/** Every texture of a WAD, by name, and the pictures by the tiles' numbers. */
export function wadSheetTextures(sheet: WadSheet): { list: SheetTexture[]; images: Map<number, PixelImage> } {
  const images = new Map<number, PixelImage>()
  const list = sheet.entries.map((entry, index): SheetTexture => {
    const { pixels } = entry
    if (pixels) images.set(index, new PixelImage(pixels.width, pixels.height, pixels.rgba))
    const note = [entry.problem ? PROBLEMS[entry.problem] : null, entry.duplicate ? DUPLICATE : null].filter(Boolean).join('. ')
    return {
      index,
      name: displayText(entry.name),
      faces: null,
      from: null,
      state: pixels ? 'picture' : 'failed',
      size: entry.width !== null && entry.height !== null ? { width: entry.width, height: entry.height } : null,
      canHighlight: false,
      hiddenAs: null,
      ...(note ? { note } : {}),
    }
  })
  return { list: list.sort(byName), images }
}

export function filterSheet(list: SheetTexture[], filter: string): SheetTexture[] {
  const wanted = filter.slice(0, FILTER_CHARS).trim().toLowerCase()
  return wanted === '' ? list : list.filter((texture) => texture.name.toLowerCase().includes(wanted))
}

export interface SheetPage {
  shown: SheetTexture[]
  page: number
  pages: number
  /** The places, from 1, of the first and last tile shown; 0 with none. */
  from: number
  to: number
}

export function sheetPage(list: SheetTexture[], wanted: number): SheetPage {
  const pages = Math.max(1, Math.ceil(list.length / SHEET_PAGE))
  const page = Math.min(Math.max(wanted, 0), pages - 1)
  const shown = list.slice(page * SHEET_PAGE, (page + 1) * SHEET_PAGE)
  return { shown, page, pages, from: shown.length ? page * SHEET_PAGE + 1 : 0, to: page * SHEET_PAGE + shown.length }
}

/** The size of a picture inside a square tile of `side` pixels, its shape kept. */
export function fitInside(width: number, height: number, side: number): { width: number; height: number } {
  const scale = side / Math.max(width, height, 1)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** Why the 3D view may show no highlight for the chosen texture, or null when it will. */
export function highlightNote(texture: SheetTexture, view: { showTools: boolean; showSky: boolean }): string | null {
  if (!texture.canHighlight) return 'Its faces cannot be picked out in the 3D view: none of them is drawn, or the map has more textures than the viewer draws apart.'
  if (texture.hiddenAs === 'tool' && !view.showTools) return 'Its faces are hidden: switch on “Show trigger and tool brushes” in the map display settings.'
  if (texture.hiddenAs === 'sky' && !view.showSky) return 'Its faces are hidden: switch on “Show sky” in the map display settings.'
  return null
}
