'use client'

import { useEffect, useRef, useState } from 'react'

import { GameIcon } from '../app/GameIcon'
import { Tip } from '../app/Tip'
import { clipOptionLabel, formatSeconds, SPEEDS } from './clipChoice'

export interface ClipInfo {
  name: string
  /** Seconds. */
  duration: number
  /** Nothing changes over its keys: a single pose. */
  isStatic: boolean
}

export interface ViewportAnimation {
  clips: ClipInfo[]
  clip: number
  playing: boolean
  loop: boolean
  speed: number
  /** Where the clip is now, in seconds. Read on a timer, so playing does not re-render the viewer. */
  time: { current: number }
  onClip: (index: number) => void
  onPlaying: (playing: boolean) => void
  onLoop: (loop: boolean) => void
  onSpeed: (speed: number) => void
  onSeek: (seconds: number) => void
}

/**
 * The animation bar over the viewport: the clip list (name and length), play or pause, loop, speed and a
 * time slider. Everything is a native control, so the keyboard and screen readers work as usual.
 */
export function ClipControls({ animation: a }: { animation: ViewportAnimation }) {
  const current = a.clips[a.clip]
  const duration = current?.duration ?? 0
  const [shown, setShown] = useState(0)
  const dragging = useRef(false)

  // Follows the clip while it plays; a slider being dragged keeps its own value.
  useEffect(() => {
    const id = setInterval(() => {
      if (!dragging.current) setShown(a.time.current)
    }, 100)
    return () => clearInterval(id)
  }, [a.time])

  const seek = (seconds: number) => {
    setShown(seconds)
    a.onSeek(seconds)
  }

  return (
    <div className="gg-vp-bar gg-vp-anim" role="group" aria-label="Animation">
      <Tip label={a.playing ? 'Pause the animation' : 'Play the animation'}>
        <button type="button" className="gg-vp-tool" onClick={() => a.onPlaying(!a.playing)} aria-label={a.playing ? 'Pause animation' : 'Play animation'}>
          <GameIcon name={a.playing ? 'pause' : 'play'} size={24} />
        </button>
      </Tip>
      <select value={a.clip} onChange={(e) => a.onClip(Number(e.target.value))} aria-label="Animation clip" title="Which animation clip plays, and how long it is">
        {a.clips.map((c, i) => (
          <option key={i} value={i}>
            {clipOptionLabel(c.name, i, c.duration, c.isStatic)}
          </option>
        ))}
      </select>
      <label className="gg-vp-check" title="Start the clip again when it ends. Off: it stops on its last frame">
        <input type="checkbox" aria-label="Loop animation" checked={a.loop} onChange={(e) => a.onLoop(e.target.checked)} /> Loop
      </label>
      <select value={a.speed} onChange={(e) => a.onSpeed(Number(e.target.value))} aria-label="Animation speed" title="How fast the clip plays">
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            {`${s}×`}
          </option>
        ))}
      </select>
      <div className="gg-vp-scrub">
        <input
          type="range"
          aria-label="Animation time"
          aria-valuetext={`${formatSeconds(shown)} of ${formatSeconds(duration)}`}
          min={0}
          max={duration || 1}
          step={0.01}
          value={Math.min(shown, duration || 1)}
          disabled={duration <= 0}
          onPointerDown={() => (dragging.current = true)}
          onPointerUp={() => (dragging.current = false)}
          onBlur={() => (dragging.current = false)}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <span aria-hidden="true">{`${formatSeconds(shown)} / ${formatSeconds(duration)}`}</span>
      </div>
    </div>
  )
}
