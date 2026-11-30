'use client'

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { Tip } from '@/components/app/Tip'
import { createViewSync, IDENTITY_PAN_ZOOM, zoomAt, type PanZoomState, type SyncBus, type ViewSync } from '@/preview/sync'
import { audioDifferences } from '@/preview/audio'
import type { PreviewSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { PreviewPanel } from './PreviewPanel'

export interface CompareItem {
  source: PreviewSource
  label: string
}

export interface CompareViewProps {
  a: CompareItem
  b: CompareItem
  /** The stored `viewport` preference; without it each viewer uses the saved one. */
  viewport?: unknown
  onViewportChange?: (next: ViewportPrefs) => void
}

const CHECKER = 'repeating-conic-gradient(#d0d0d0 0% 25%, #f4f4f4 0% 50%) 50% / 16px 16px'

/** Wheel to zoom, drag to pan (images and sprites). Synced panes share `bus`. */
function PanZoom({ bus, children }: { bus?: SyncBus<PanZoomState>; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null)
  const [id] = useState(() => Symbol('panzoom'))
  const [view, setView] = useState<PanZoomState>(IDENTITY_PAN_ZOOM)
  const current = useRef(view)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const busRef = useRef(bus)

  const change = (next: PanZoomState) => {
    current.current = next
    setView(next)
    busRef.current?.publish(id, next)
  }
  const changeRef = useRef(change)
  useEffect(() => {
    changeRef.current = change
    busRef.current = bus
  })

  useEffect(() => {
    if (!bus) return
    // The first pane to subscribe sets the shared starting point.
    if (!bus.last()) bus.publish(id, current.current)
    return bus.subscribe(id, (next) => {
      current.current = next
      setView(next)
    })
  }, [bus, id])

  // A native listener: React's wheel handler is passive and cannot stop the page from scrolling.
  useEffect(() => {
    const el = host.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const box = el.getBoundingClientRect()
      changeRef.current(zoomAt(current.current, Math.exp(-e.deltaY * 0.0015), e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, select, label')) return
    e.preventDefault() // no native image drag
    drag.current = { x: e.clientX, y: e.clientY }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const from = drag.current
    if (!from) return
    drag.current = { x: e.clientX, y: e.clientY }
    change({ ...current.current, x: current.current.x + e.clientX - from.x, y: current.current.y + e.clientY - from.y })
  }
  const up = () => {
    drag.current = null
  }

  return (
    <div>
      <div
        ref={host}
        data-testid="panzoom"
        data-transform={`${view.scale.toFixed(3)},${view.x.toFixed(0)},${view.y.toFixed(0)}`}
        style={{ overflow: 'hidden', cursor: 'grab', touchAction: 'none' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transformOrigin: 'center' }}>{children}</div>
      </div>
      <button type="button" onClick={() => change(IDENTITY_PAN_ZOOM)} aria-label="Reset zoom">
        Reset zoom
      </button>
    </div>
  )
}

function Pane({
  pane,
  item,
  sync,
  viewport,
  onViewportChange,
  audible,
  changedFacts,
}: {
  pane: 'a' | 'b'
  item: CompareItem
  sync?: ViewSync
  viewport?: unknown
  onViewportChange?: (next: ViewportPrefs) => void
  audible?: boolean
  changedFacts?: Set<string>
}) {
  const panel = <PreviewPanel source={item.source} viewport={viewport} onViewportChange={onViewportChange} sync={sync} audible={audible} changedFacts={changedFacts} />
  const flat = item.source.kind === 'image' || item.source.kind === 'sprite'
  return (
    <section data-testid="compare-pane" data-pane={pane} aria-label={item.label} style={{ flex: '1 1 320px', minWidth: 0 }}>
      <h3 style={{ fontSize: '1rem', margin: '0 0 8px', overflowWrap: 'anywhere' }}>{item.label}</h3>
      {/* Only images and sprites are wrapped; models, video and audio take the shared channel themselves. */}
      {flat ? <PanZoom bus={sync?.panZoom}>{panel}</PanZoom> : panel}
    </section>
  )
}

/** The natural size of both images, once loaded; the split slider needs them to be identical. */
function useSameSize(a: PreviewSource, b: PreviewSource): { width: number; height: number } | null {
  const urlA = a.kind === 'image' ? a.url : null
  const urlB = b.kind === 'image' ? b.url : null
  const [result, setResult] = useState<{ key: string; width: number; height: number } | null>(null)
  const key = `${urlA} ${urlB}`
  useEffect(() => {
    if (!urlA || !urlB) return
    let live = true
    const size = (url: string) =>
      new Promise<[number, number]>((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve([img.naturalWidth, img.naturalHeight])
        img.onerror = reject
        img.src = url
      })
    Promise.all([size(urlA), size(urlB)])
      .then(([[wa, ha], [wb, hb]]) => {
        if (live && wa > 0 && ha > 0 && wa === wb && ha === hb) setResult({ key, width: wa, height: ha })
      })
      .catch(() => {}) // the panes show their own load errors
    return () => {
      live = false
    }
  }, [urlA, urlB, key])
  return result && result.key === key ? result : null
}

const layer = { position: 'absolute', inset: 0, width: '100%', height: '100%', imageRendering: 'pixelated' } as const

/** Two same-size images on top of each other: A left of the divider, B right of it. */
function SplitSlider({ a, b, width, height }: { a: { url: string; label: string }; b: { url: string; label: string }; width: number; height: number }) {
  const [split, setSplit] = useState(50)
  const dragging = useRef(false)
  const moveTo = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (box.width > 0) setSplit(Math.min(100, Math.max(0, ((e.clientX - box.left) / box.width) * 100)))
  }
  const stop = () => {
    dragging.current = false
  }
  return (
    <div data-testid="compare-split" data-split={Math.round(split)} style={{ maxWidth: `min(100%, ${Math.max(width, 320)}px, ${(560 * width) / height}px)`, margin: '0 auto' }}>
      <div
        style={{ position: 'relative', aspectRatio: `${width} / ${height}`, background: CHECKER, cursor: 'ew-resize', touchAction: 'none', userSelect: 'none' }}
        onPointerDown={(e) => {
          e.preventDefault()
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          moveTo(e)
        }}
        onPointerMove={(e) => {
          if (dragging.current) moveTo(e)
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={b.url} alt={b.label} draggable={false} style={{ ...layer, clipPath: `inset(0 0 0 ${split}%)` }} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={a.url} alt={a.label} draggable={false} style={{ ...layer, clipPath: `inset(0 ${100 - split}% 0 0)` }} />
        <div aria-hidden style={{ position: 'absolute', top: 0, bottom: 0, left: `${split}%`, width: 2, marginLeft: -1, background: '#ff3b30' }} />
      </div>
      <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Split position" style={{ width: '100%' }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <span>Left: {a.label}</span>
        <span>Right: {b.label}</span>
      </div>
    </div>
  )
}

/**
 * The viewer part of version compare: two panes using the normal viewers, an optional "Synced views"
 * switch (one camera for models, shared zoom and pan for images and sprites, shared play position for
 * video and audio), a split slider for two images of the same size, and for two audio files an A / B
 * listen switch (both play in step, one is heard) and their differing facts marked. It only reads.
 */
export function CompareView({ a, b, viewport, onViewportChange }: CompareViewProps) {
  const [synced, setSynced] = useState(false)
  const [mode, setMode] = useState<'sides' | 'split'>('sides')
  const sameSize = useSameSize(a.source, b.source)
  const split = mode === 'split' && sameSize !== null && a.source.kind === 'image' && b.source.kind === 'image'
  const pair = JSON.stringify([a.source, b.source])
  // A fresh channel each time sync is switched on, and for each new pair.
  const sync = useMemo(() => (synced && pair ? createViewSync() : undefined), [synced, pair])
  const bothAudio = a.source.kind === 'audio' && b.source.kind === 'audio'
  const [listen, setListen] = useState<'a' | 'b'>('a')
  const changedFacts = useMemo(
    () => (a.source.kind === 'audio' && b.source.kind === 'audio' ? audioDifferences(a.source.facts ?? {}, b.source.facts ?? {}) : undefined),
    [a.source, b.source],
  )
  // With synced views both audio panes play together: only the chosen one is heard.
  const audible = (pane: 'a' | 'b') => (bothAudio && synced ? listen === pane : true)

  return (
    <div data-testid="compare" data-synced={String(synced)} data-mode={split ? 'split' : 'sides'}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        {!split && (
          <label>
            <Tip label="What you do on one side also happens on the other: 3D camera, picture zoom and pan, or video and audio playback.">
              <input type="checkbox" checked={synced} onChange={(e) => setSynced(e.target.checked)} aria-label="Synced views" />
            </Tip>{' '}
            Synced views
          </label>
        )}
        {bothAudio && synced && (
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', gap: 12 }} aria-label="Listen to">
            <label>
              <input type="radio" name="compare-listen" checked={listen === 'a'} onChange={() => setListen('a')} aria-label={`Listen to ${a.label}`} /> Listen to A
            </label>
            <label>
              <input type="radio" name="compare-listen" checked={listen === 'b'} onChange={() => setListen('b')} aria-label={`Listen to ${b.label}`} /> Listen to B
            </label>
          </fieldset>
        )}
        {sameSize && (
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', gap: 12 }} aria-label="Compare mode">
            <label>
              <input type="radio" name="compare-mode" checked={!split} onChange={() => setMode('sides')} aria-label="Side by side" /> Side by side
            </label>
            <label>
              <input type="radio" name="compare-mode" checked={split} onChange={() => setMode('split')} aria-label="Split slider" /> Split slider
            </label>
          </fieldset>
        )}
      </div>
      {split ? (
        <Hint>Drag across the picture, or use the slider below it, to move the divider.</Hint>
      ) : (
        <>
          {[a, b].some((x) => x.source.kind === 'image' || x.source.kind === 'sprite') ? <Hint>Scroll over a picture or sprite to zoom, and drag it to pan.</Hint> : null}
          {!sameSize && a.source.kind === 'image' && b.source.kind === 'image' ? <Hint>A split slider is offered when both images have the same pixel size.</Hint> : null}
        </>
      )}
      {split && a.source.kind === 'image' && b.source.kind === 'image' ? (
        <SplitSlider a={{ url: a.source.url, label: a.label }} b={{ url: b.source.url, label: b.label }} width={sameSize.width} height={sameSize.height} />
      ) : (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Pane pane="a" item={a} sync={sync} viewport={viewport} onViewportChange={onViewportChange} audible={audible('a')} changedFacts={changedFacts} />
          <Pane pane="b" item={b} sync={sync} viewport={viewport} onViewportChange={onViewportChange} audible={audible('b')} changedFacts={changedFacts} />
        </div>
      )}
    </div>
  )
}
