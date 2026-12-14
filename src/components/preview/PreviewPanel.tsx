'use client'

import dynamic from 'next/dynamic'
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { isModelSource } from '@/preview/poster'
import type { ViewSync } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'
import { parseViewport, type ViewportPrefs } from '@/preview/viewport'

import { AudioPlayer } from './AudioPlayer'
import { useViewportPrefs } from './useViewportPrefs'
import { VideoPlayer } from './VideoPlayer'

// Viewers touch WebGL, so they load on the client only.
const MeshViewer = dynamic(() => import('./MeshViewer').then((m) => m.MeshViewer), { ssr: false })
const SpritePlayer = dynamic(() => import('./SpritePlayer').then((m) => m.SpritePlayer), { ssr: false })
const HdrExrViewer = dynamic(() => import('./HdrExrViewer').then((m) => m.HdrExrViewer), { ssr: false })
const FontViewer = dynamic(() => import('./FontViewer').then((m) => m.FontViewer), { ssr: false })
// Lazy: the map viewer and its worker load only for a .map.
const QuakeMapViewer = dynamic(() => import('./quake/QuakeMapViewer').then((m) => m.QuakeMapViewer), { ssr: false })
const QuakeWadViewer = dynamic(() => import('./quake/QuakeWadViewer').then((m) => m.QuakeWadViewer), { ssr: false })
const MaterialViewer = dynamic(() => import('./godot/MaterialViewer').then((m) => m.MaterialViewer), { ssr: false })
const GodotSceneViewer = dynamic(() => import('./godot/SceneViewer').then((m) => m.SceneViewer), { ssr: false })
const ShaderViewer = dynamic(() => import('./godot/ShaderViewer').then((m) => m.ShaderViewer), { ssr: false })
const GmTilesetViewer = dynamic(() => import('./gamemaker/GmTilesetViewer').then((m) => m.GmTilesetViewer), { ssr: false })
const GmFontViewer = dynamic(() => import('./gamemaker/GmFontViewer').then((m) => m.GmFontViewer), { ssr: false })
const GmPathViewer = dynamic(() => import('./gamemaker/GmPathViewer').then((m) => m.GmPathViewer), { ssr: false })
const GmCurveViewer = dynamic(() => import('./gamemaker/GmCurveViewer').then((m) => m.GmCurveViewer), { ssr: false })
const GmSequenceViewer = dynamic(() => import('./gamemaker/GmSequenceViewer').then((m) => m.GmSequenceViewer), { ssr: false })
const GmRoomViewer = dynamic(() => import('./gamemaker/GmRoomViewer').then((m) => m.GmRoomViewer), { ssr: false })


/**
 * Switches on the source kind. The root carries the test hooks Bug Fixing's screenshot gate uses:
 * data-testid="preview", data-kind, data-rendered ("true" after the first frame with content),
 * data-rendered is "empty" when a model has no geometry. data-frame (sprites and video: current frame index). A new source remounts the body, which resets them.
 */
export function PreviewPanel(props: PanelProps) {
  return <PanelBody key={JSON.stringify(props.source)} {...props} />
}

interface PanelProps {
  source: PreviewSource
  viewport?: unknown
  onViewportChange?: (next: ViewportPrefs) => void
  /** Compare view only: keeps this viewer's camera or play position in step with the other pane. */
  sync?: ViewSync
  /** Compare view only, audio: false keeps this side playing in step but silent (A/B listen). */
  audible?: boolean
  /** Compare view only, audio: the fact rows that differ from the other version. */
  changedFacts?: Set<string>
}

/** A viewer that throws while rendering shows a message instead of taking the page down. */
class PreviewErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <p role="alert">Could not preview this file.</p> : this.props.children
  }
}

/** Textures up to this size (either side) are treated as pixel art and shown with nearest-neighbour scaling. */
export const PIXEL_ART_MAX_SIDE = 256

/** True for small images, where crisp pixels matter; large textures and photos scale smoothly. */
export const isPixelArtSize = (naturalWidth: number, naturalHeight: number) =>
  naturalWidth > 0 && naturalHeight > 0 && naturalWidth <= PIXEL_ART_MAX_SIDE && naturalHeight <= PIXEL_ART_MAX_SIDE

/** The <img> is server-rendered and may finish loading before hydration, so onLoad can be missed: check `complete` too. */
function ImagePreview({ url, onRendered }: { url: string; onRendered: () => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState(false)
  const [pixelArt, setPixelArt] = useState(false)
  const loaded = useCallback(
    (el: HTMLImageElement) => {
      setPixelArt(isPixelArtSize(el.naturalWidth, el.naturalHeight))
      onRendered()
    },
    [onRendered],
  )
  useEffect(() => {
    const el = ref.current
    if (el?.complete) {
      if (el.naturalWidth > 0) loaded(el)
      else setFailed(true)
    }
  }, [loaded])
  if (failed) return <p role="alert">This image could not be loaded.</p>
  return (
    <div className="gg-checker" style={{ display: 'flex', justifyContent: 'center', padding: 8 }}>
      {/* Raw bytes route; never an inline SVG. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={ref} src={url} alt="Image preview" style={{ maxWidth: '100%', maxHeight: 'min(72vh, 900px)', minWidth: 192, minHeight: 192, objectFit: 'contain', imageRendering: pixelArt ? 'pixelated' : 'auto' }} data-pixel-art={pixelArt ? 'true' : 'false'} onLoad={(e) => loaded(e.currentTarget)} onError={() => setFailed(true)} />
    </div>
  )
}

function PanelBody({ source, viewport, onViewportChange, sync, audible, changedFacts }: PanelProps) {
  // `viewport` is the stored `viewport` preference (any shape): invalid parts fall back to defaults.
  // Keyed by the serialized value, so a new object with equal content does not reset the viewer.
  // An explicit `viewport` prop wins; otherwise the user's saved preference from PrefsProvider (if any).
  const stored = useViewportPrefs()
  const effective = viewport ?? stored.viewport
  const onChange = onViewportChange ?? stored.save
  const viewportKey = JSON.stringify(effective ?? null)
  const prefs = useMemo(() => parseViewport(JSON.parse(viewportKey)), [viewportKey])
  const [rendered, setRendered] = useState<'false' | 'true' | 'empty'>('false')
  const [frame, setFrame] = useState(0)
  const onRendered = useCallback(() => setRendered('true'), [])
  const onEmpty = useCallback(() => setRendered('empty'), [])
  const onFrame = useCallback((i: number) => setFrame(i), [])

  return (
    <div
      data-testid="preview"
      data-kind={source.kind}
      data-rendered={rendered}
      {...(source.kind === 'sprite' || source.kind === 'video' ? { 'data-frame': String(frame) } : {})}
      style={{ width: '100%' }}
    >
      <PreviewErrorBoundary>
        {isModelSource(source) && <MeshViewer source={source} onRendered={onRendered} onEmpty={onEmpty} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'sprite' && <SpritePlayer source={source} onRendered={onRendered} onFrame={onFrame} sync={sync?.play} />}
        {source.kind === 'video' && <VideoPlayer source={source} onRendered={onRendered} onFrame={onFrame} sync={sync?.play} />}
        {source.kind === 'audio' && <AudioPlayer source={source} onRendered={onRendered} sync={sync?.play} audible={audible} changedFacts={changedFacts} />}
        {source.kind === 'quake-map' && <QuakeMapViewer source={source} onRendered={onRendered} onEmpty={onEmpty} viewport={prefs} />}
        {source.kind === 'quake-wad' && <QuakeWadViewer source={source} onRendered={onRendered} onEmpty={onEmpty} />}
        {source.kind === 'godot-material' && <MaterialViewer source={source} onRendered={onRendered} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'godot-scene' && <GodotSceneViewer source={source} onRendered={onRendered} onEmpty={onEmpty} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'godot-shader' && <ShaderViewer source={source} onRendered={onRendered} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'gm-tileset' && <GmTilesetViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-font' && <GmFontViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-path' && <GmPathViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-curve' && <GmCurveViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-sequence' && <GmSequenceViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-room' && <GmRoomViewer source={source} onRendered={onRendered} onEmpty={onEmpty} />}
        {source.kind === 'image' && <ImagePreview url={source.url} onRendered={onRendered} />}
        {source.kind === 'hdr-image' && <HdrExrViewer source={source} onRendered={onRendered} />}
        {source.kind === 'font' && <FontViewer source={source} onRendered={onRendered} />}
      </PreviewErrorBoundary>
      {source.kind === 'none' && <p role="status">{source.reason === 'excluded (code)' ? 'excluded (code)' : `No preview: ${source.reason}`}</p>}
    </div>
  )
}
