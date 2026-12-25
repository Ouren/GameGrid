'use client'

import dynamic from 'next/dynamic'
import { Component, useCallback, useMemo, useState, type ReactNode } from 'react'

import { isModelSource } from '@/preview/poster'
import type { ViewSync } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'
import { parseViewport, type ViewportPrefs } from '@/preview/viewport'

import { AudioPlayer } from './AudioPlayer'
import { TextureInspector } from './TextureInspector'
import { isPixelArtSize, PIXEL_ART_MAX_SIDE } from './textureInspectorMath'
import { useViewportPrefs } from './useViewportPrefs'
import { VideoPlayer } from './VideoPlayer'

// Viewers touch WebGL, so they load on the client only.
const MeshViewer = dynamic(() => import('./MeshViewer').then((m) => m.MeshViewer), { ssr: false })
const SpritePlayer = dynamic(() => import('./SpritePlayer').then((m) => m.SpritePlayer), { ssr: false })
const AsepriteViewer = dynamic(() => import('./AsepriteViewer').then((m) => m.AsepriteViewer), { ssr: false })
const TiledMapViewer = dynamic(() => import('./TiledMapViewer').then((m) => m.TiledMapViewer), { ssr: false })
const LdtkViewer = dynamic(() => import('./LdtkViewer').then((m) => m.LdtkViewer), { ssr: false })
const SpineViewer = dynamic(() => import('./SpineViewer').then((m) => m.SpineViewer), { ssr: false })
const HdrExrViewer = dynamic(() => import('./HdrExrViewer').then((m) => m.HdrExrViewer), { ssr: false })
const Ktx2Viewer = dynamic(() => import('./Ktx2Viewer').then((m) => m.Ktx2Viewer), { ssr: false })
const FontViewer = dynamic(() => import('./FontViewer').then((m) => m.FontViewer), { ssr: false })
const TextDocumentViewer = dynamic(() => import('./TextDocumentViewer').then((m) => m.TextDocumentViewer), { ssr: false })
// Lazy: the map viewer and its worker load only for a .map.
const QuakeMapViewer = dynamic(() => import('./quake/QuakeMapViewer').then((m) => m.QuakeMapViewer), { ssr: false })
const QuakeWadViewer = dynamic(() => import('./quake/QuakeWadViewer').then((m) => m.QuakeWadViewer), { ssr: false })
const MaterialViewer = dynamic(() => import('./scene3d/MaterialViewer').then((m) => m.MaterialViewer), { ssr: false })
const SceneViewer = dynamic(() => import('./scene3d/SceneViewer').then((m) => m.SceneViewer), { ssr: false })
const GodotScene2dViewer = dynamic(() => import('./godot/GodotScene2dViewer').then((m) => m.GodotScene2dViewer), { ssr: false })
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

export { isPixelArtSize, PIXEL_ART_MAX_SIDE }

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
        {source.kind === 'aseprite' && <AsepriteViewer source={source} onRendered={onRendered} onFrame={onFrame} sync={sync?.play} />}
        {source.kind === 'tiled-map' && <TiledMapViewer source={source} onRendered={onRendered} />}
        {source.kind === 'ldtk' && <LdtkViewer source={source} onRendered={onRendered} />}
        {source.kind === 'spine' && <SpineViewer source={source} onRendered={onRendered} />}
        {source.kind === 'video' && <VideoPlayer source={source} onRendered={onRendered} onFrame={onFrame} sync={sync?.play} />}
        {source.kind === 'audio' && <AudioPlayer source={source} onRendered={onRendered} sync={sync?.play} audible={audible} changedFacts={changedFacts} />}
        {source.kind === 'quake-map' && <QuakeMapViewer source={source} onRendered={onRendered} onEmpty={onEmpty} viewport={prefs} />}
        {source.kind === 'quake-wad' && <QuakeWadViewer source={source} onRendered={onRendered} onEmpty={onEmpty} />}
        {source.kind === 'material' && <MaterialViewer source={source} onRendered={onRendered} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'scene-3d' && <SceneViewer source={source} onRendered={onRendered} onEmpty={onEmpty} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'godot-scene-2d' && <GodotScene2dViewer source={source} onRendered={onRendered} onEmpty={onEmpty} />}
        {source.kind === 'godot-shader' && <ShaderViewer source={source} onRendered={onRendered} viewport={prefs} onViewportChange={onChange} sync={sync?.camera} />}
        {source.kind === 'gm-tileset' && <GmTilesetViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-font' && <GmFontViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-path' && <GmPathViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-curve' && <GmCurveViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-sequence' && <GmSequenceViewer source={source} onRendered={onRendered} />}
        {source.kind === 'gm-room' && <GmRoomViewer source={source} onRendered={onRendered} onEmpty={onEmpty} />}
        {source.kind === 'image' && <TextureInspector url={source.url} onRendered={onRendered} />}
        {source.kind === 'ktx2-image' && <Ktx2Viewer source={source} onRendered={onRendered} />}
        {source.kind === 'hdr-image' && <HdrExrViewer source={source} onRendered={onRendered} />}
        {source.kind === 'font' && <FontViewer source={source} onRendered={onRendered} />}
        {source.kind === 'text' && <TextDocumentViewer source={source} onRendered={onRendered} />}
      </PreviewErrorBoundary>
      {source.kind === 'none' && <p role="status">{source.reason === 'excluded (code)' ? 'excluded (code)' : `No preview: ${source.reason}`}</p>}
    </div>
  )
}
