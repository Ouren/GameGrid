'use client'

import { AnimatedSprite, Application, ImageSource, Texture } from 'pixi.js'
import { useEffect, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

type SpriteSource = Extract<PreviewSource, { kind: 'sprite' }>

const CHECKER = 'repeating-conic-gradient(#d0d0d0 0% 25%, #f4f4f4 0% 50%) 50% / 16px 16px'
const MAX_W = 640
const MAX_H = 400

async function loadTexture(url: string, signal: AbortSignal): Promise<Texture> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error('frame failed to load')
  const bitmap = await createImageBitmap(await res.blob())
  const texture = new Texture({ source: new ImageSource({ resource: bitmap, scaleMode: 'nearest' }) })
  return texture
}

export function SpritePlayer({ source, onRendered, onFrame }: { source: SpriteSource; onRendered: () => void; onFrame: (i: number) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const sprite = useRef<AnimatedSprite | null>(null)
  const [playing, setPlaying] = useState(true)
  const [frame, setFrame] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    const app = new Application()
    let initDone = false
    let destroyed = false
    const textures: Texture[] = []

    const destroy = () => {
      if (destroyed) return
      destroyed = true
      sprite.current = null
      if (initDone) app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true })
      else textures.forEach((t) => t.destroy(true))
    }

    ;(async () => {
      try {
        for (const url of source.frames) textures.push(await loadTexture(url, abort.signal))
        if (abort.signal.aborted) return destroy()
        const first = textures[0]!
        const w = source.width ?? first.width
        const h = source.height ?? first.height
        const scale = Math.max(1, Math.floor(Math.min(MAX_W / w, MAX_H / h))) // integer zoom keeps pixels crisp
        await app.init({ width: w * scale, height: h * scale, backgroundAlpha: 0, antialias: false, autoDensity: true, preference: 'webgl', preserveDrawingBuffer: true })
        initDone = true
        if (abort.signal.aborted || !host.current) return destroy()
        const canvas = app.canvas as HTMLCanvasElement
        canvas.style.imageRendering = 'pixelated'
        canvas.addEventListener('webglcontextlost', (e) => {
          e.preventDefault()
          setError('Preview paused: the graphics context was lost.')
        })
        host.current.appendChild(canvas)
        const anim = new AnimatedSprite(textures)
        anim.scale.set(scale)
        anim.animationSpeed = source.fps / 60 // ticker runs at 60 fps
        anim.loop = true
        anim.onFrameChange = (i) => {
          setFrame(i)
          onFrame(i)
        }
        app.stage.addChild(anim)
        sprite.current = anim
        anim.play()
        app.render()
        onRendered()
      } catch {
        if (!abort.signal.aborted) setError('This sprite could not be loaded.')
        destroy()
      }
    })()

    return () => {
      abort.abort()
      destroy()
    }
  }, [source, onRendered, onFrame])

  const toggle = () => {
    const s = sprite.current
    if (!s) return
    if (s.playing) s.stop()
    else s.play()
    setPlaying(s.playing)
  }

  if (error) return <p role="alert">{error}</p>
  return (
    <div>
      <div ref={host} style={{ background: CHECKER, display: 'flex', justifyContent: 'center', padding: 8, minHeight: 64 }} aria-label="Sprite animation" />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8 }}>
        <button type="button" onClick={toggle} aria-label={playing ? 'Pause animation' : 'Play animation'}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <span aria-live="off">
          Frame {frame + 1} / {source.frames.length} · {source.fps} fps
        </span>
      </div>
    </div>
  )
}
