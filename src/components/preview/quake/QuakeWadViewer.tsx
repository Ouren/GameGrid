'use client'

/**
 * The texture sheet of a .wad file (docs/engines/quake.md "As built (1b-3)"). The browser worker
 * reads the WAD by ranges and decodes it, with the same caps and the same palette rules as for a
 * map; this shows the tiles. There is no 3D view and nothing is drawn with WebGL. The worker, and
 * with it every fetch, ends when this goes away or gets another source. Names are React text.
 */
import { useEffect, useMemo, useState } from 'react'

import type { WadSheet } from '@/engine/quake/wadTextures'
import type { PreviewSource } from '@/preview/types'

import { runWadSheetWorker, type WorkerLike } from './runQuakeWorker'
import { SheetTiles } from './SheetParts'
import { wadSheetTextures } from './textureSheet'
import { PaletteBanner, WadNoteList } from './WadNoteList'
import { paletteBanner, wadSheetNotes } from './wadNotes'

type WadSource = Extract<PreviewSource, { kind: 'quake-wad' }>

function Sheet({ source, sheet, onRendered, onEmpty }: { source: WadSource; sheet: WadSheet; onRendered: () => void; onEmpty?: () => void }) {
  const { list, images } = useMemo(() => wadSheetTextures(sheet), [sheet])
  const notes = useMemo(() => wadSheetNotes(sheet, source), [sheet, source])
  const pictures = images.size
  const lost = sheet.flavour === null

  useEffect(() => {
    if (lost) return
    if (pictures > 0) onRendered()
    else onEmpty?.()
  }, [lost, pictures, onRendered, onEmpty])

  if (lost) {
    return (
      <div role="alert">
        Could not read this WAD file.
        <WadNoteList notes={notes} />
      </div>
    )
  }
  return (
    <SheetTiles list={list} empty="This WAD has no textures that can be shown." imageOf={(texture) => images.get(texture.index)}>
      <WadNoteList notes={notes} />
    </SheetTiles>
  )
}

const bannerOf = (source: WadSource, sheet: WadSheet) =>
  sheet.flavour === null ? null : paletteBanner(sheet.palette, source.paletteUnsearched === true, 'WAD', sheet.entries.some((e) => e.pixels?.colours === 'placeholder'), source)

function summaryOf(sheet: WadSheet): string {
  if (sheet.flavour === null) return ''
  return `${sheet.flavour} texture archive: ${sheet.entries.length.toLocaleString('en-US')} ${sheet.entries.length === 1 ? 'texture' : 'textures'} listed.`
}

interface Props {
  source: WadSource
  onRendered: () => void
  onEmpty?: () => void
  /** Replaced in tests. */
  createWorker?: () => WorkerLike
}

export function QuakeWadViewer({ source, onRendered, onEmpty, createWorker }: Props) {
  // By content: a new object that says the same does not read the WAD again.
  const key = JSON.stringify(source)
  const [loaded, setLoaded] = useState<{ key: string; sheet: WadSheet } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    const { name, url, paletteUrl } = JSON.parse(key) as WadSource
    // The worker has no address of the page to resolve an app route with.
    const absolute = (route: string) => new URL(route, window.location.href).href
    runWadSheetWorker({ kind: 'sheet', wad: { name, url: absolute(url) }, ...(paletteUrl ? { paletteUrl: absolute(paletteUrl) } : {}) }, { signal: abort.signal, create: createWorker })
      .then((sheet) => {
        if (!abort.signal.aborted) setLoaded({ key, sheet })
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return
        console.warn('[preview] the WAD could not be previewed:', e instanceof Error ? e.name : 'unknown')
        setFailedKey(key)
      })
    return () => abort.abort()
  }, [key, createWorker])

  if (failedKey === key) return <p role="alert">Could not preview this file. Reload the page to try again.</p>
  const sheet = loaded?.key === key ? loaded.sheet : null
  return (
    <div data-testid={sheet ? 'quake-wad-viewer' : undefined}>
      {sheet && <PaletteBanner text={bannerOf(source, sheet)} />}
      {/* One node from the wait to the result: a region that arrives with its text is not announced. */}
      <p role="status" data-testid={sheet ? undefined : 'quake-loading'} style={{ margin: '0 0 4px' }}>
        {sheet ? summaryOf(sheet) : 'Reading the WAD…'}
      </p>
      {sheet && <Sheet key={key} source={source} sheet={sheet} onRendered={onRendered} onEmpty={onEmpty} />}
    </div>
  )
}
