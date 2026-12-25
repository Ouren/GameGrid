'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { compositeAseFrame, decodeAseprite, type AseDecodedResult } from '@/engine/image/aseprite'
import type { PlayState, SyncBus } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'

import { boundedUnzlib } from './boundedUnzlib'
import { SpritePlayer } from './SpritePlayer'

type AsepriteSource = Extract<PreviewSource, { kind: 'aseprite' }>
type SpriteSource = Extract<PreviewSource, { kind: 'sprite' }>

const NOOP = () => undefined

async function rgbaToBlobUrl(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  rgba: Uint8Array,
  width: number,
  height: number,
): Promise<string> {
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const img = ctx.createImageData(width, height)
  img.data.set(rgba)
  ctx.putImageData(img, 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Failed to encode Aseprite frame')
  return URL.createObjectURL(blob)
}

/**
 * Interactive Aseprite (`.ase` / `.aseprite`) viewer decoding multi-frame animations and tags
 * on the client with live per-layer visibility toggles, reusing `SpritePlayer` for playback.
 */
export function AsepriteViewer({
  source,
  onRendered,
  onFrame,
  sync,
}: {
  source: AsepriteSource
  onRendered: () => void
  onFrame?: (i: number) => void
  sync?: SyncBus<PlayState>
}) {
  return <AsepriteBody key={source.url} source={source} onRendered={onRendered} onFrame={onFrame} sync={sync} />
}

function AsepriteBody({
  source,
  onRendered,
  onFrame,
  sync,
}: {
  source: AsepriteSource
  onRendered: () => void
  onFrame?: (i: number) => void
  sync?: SyncBus<PlayState>
}) {
  const urlsRef = useRef<string[]>([])
  const [decoded, setDecoded] = useState<AseDecodedResult | null>(null)
  const [layerVis, setLayerVis] = useState<boolean[]>([])
  const [frameUrls, setFrameUrls] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    return () => {
      for (const u of urlsRef.current) URL.revokeObjectURL(u)
      urlsRef.current = []
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let active = true
    fetch(source.url, { signal: abort.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.arrayBuffer()
      })
      .then((buf) => {
        if (!active || abort.signal.aborted) return
        const result = decodeAseprite(new Uint8Array(buf), (comp, maxOut) => boundedUnzlib(comp, maxOut))
        setDecoded(result)
        setLayerVis(result.layers.map((l) => l.visible))
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return
        setError(err instanceof Error && err.message ? err.message : 'Could not decode this Aseprite file.')
      })
    return () => {
      active = false
      abort.abort()
    }
  }, [source.url])

  useEffect(() => {
    if (!decoded) return
    let active = true
    const build = async () => {
      const nextUrls: string[] = []
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('2D canvas unavailable')
      try {
        for (const frame of decoded.frames) {
          if (!active) break
          const rgba =
            layerVis.length === decoded.layers.length && decoded.layers.length > 0
              ? compositeAseFrame(decoded.width, decoded.height, decoded.layers, frame.cels, layerVis)
              : frame.rgba
          nextUrls.push(await rgbaToBlobUrl(canvas, ctx, rgba, decoded.width, decoded.height))
        }
      } catch (err) {
        for (const u of nextUrls) URL.revokeObjectURL(u)
        throw err
      }
      if (!active) {
        for (const u of nextUrls) URL.revokeObjectURL(u)
        return
      }
      for (const u of urlsRef.current) URL.revokeObjectURL(u)
      urlsRef.current = nextUrls
      setFrameUrls(nextUrls)
    }
    build().catch((err) => {
      if (active) setError(err instanceof Error && err.message ? err.message : 'Could not render Aseprite frames.')
    })
    return () => {
      active = false
    }
  }, [decoded, layerVis])

  const spriteSource = useMemo<SpriteSource | null>(() => {
    if (!decoded || frameUrls.length === 0) return null
    const durations = decoded.frames.map((f) => f.durationMs)
    const avgMs = durations.reduce((a, b) => a + b, 0) / durations.length
    const fps = Math.max(1, Math.min(60, Math.round(1000 / Math.max(16, avgMs))))
    const baseMs = 1000 / fps
    const frameWeights = durations.map((ms) => Math.max(0.05, ms / baseMs))
    const animations = decoded.tags
      .filter((t) => t.fromFrame < frameUrls.length)
      .map((t) => {
        const start = Math.max(0, t.fromFrame)
        const end = Math.min(frameUrls.length - 1, Math.max(start, t.toFrame))
        const sliceFrames = frameUrls.slice(start, end + 1)
        const sliceDur = durations.slice(start, end + 1)
        if (t.direction === 'reverse' || t.direction === 'pingpong_reverse') {
          sliceFrames.reverse()
          sliceDur.reverse()
        }
        const tAvg = sliceDur.reduce((a, b) => a + b, 0) / Math.max(1, sliceDur.length)
        const tagFps = Math.max(1, Math.min(60, Math.round(1000 / Math.max(16, tAvg))))
        const tagBaseMs = 1000 / tagFps
        return {
          name: t.name,
          frames: sliceFrames,
          frameDurations: sliceDur.map((ms) => Math.max(0.05, ms / tagBaseMs)),
          fps: tagFps,
          playback: (t.direction === 'pingpong' || t.direction === 'pingpong_reverse' ? 'pingpong' : 'loop') as 'loop' | 'pingpong',
        }
      })
    return {
      kind: 'sprite',
      frames: frameUrls,
      frameDurations: frameWeights,
      fps,
      width: decoded.width,
      height: decoded.height,
      playback: 'loop',
      ...(animations.length > 0 ? { animations } : {}),
    }
  }, [decoded, frameUrls])

  if (error) return <p role="alert">{error}</p>
  if (!decoded || !spriteSource) return <p role="status">Decoding Aseprite file…</p>

  const normalLayers = decoded.layers.filter((l) => !l.isGroup)

  return (
    <div data-testid="aseprite-viewer">
      {normalLayers.length > 1 && (
        <div
          aria-label="Aseprite layers"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8, fontSize: 12 }}
        >
          <span>Layers:</span>
          {normalLayers.map((layer) => (
            <label key={layer.index} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={layerVis[layer.index] !== false}
                onChange={(e) => {
                  const checked = e.target.checked
                  setLayerVis((prev) => {
                    const next = [...prev]
                    next[layer.index] = checked
                    return next
                  })
                }}
              />
              {layer.name}
            </label>
          ))}
        </div>
      )}
      <SpritePlayer source={spriteSource} onRendered={onRendered} onFrame={onFrame ?? NOOP} sync={sync} />
    </div>
  )
}
