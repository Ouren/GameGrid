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
  /** Where the clip comes from when not the model's own file: the list shows these under a heading. */
  group?: string
}

export interface LibraryMatch {
  fileId: string
  label: string
  relPath: string
  kind: 'exact' | 'suggested'
  used: boolean
  clipCount: number
  /** The file could not be read, so its clips are not in the list. */
  failed: boolean
}

/** Clips that live in other files and fit this model (src/preview/clipMatches.ts). */
export interface ClipLibraryView {
  autoUse: boolean
  /** The switch can be saved only when the model's folder belongs to a project. */
  canSave: boolean
  matches: LibraryMatch[]
  missing: { name: string; relPath: string }[]
  onChoose: (fileId: string, state: 'use' | 'reject') => void
  onUseAll: () => void
  onAutoUse: (on: boolean) => void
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
  library?: ClipLibraryView
}

/**
 * The animation bar over the viewport: the clip list (name and length), play or pause, loop, speed and a
 * time slider. Everything is a native control, so the keyboard and screen readers work as usual.
 */
export function ClipControls({ animation: a }: { animation: ViewportAnimation }) {
  const lib = a.library
  const current = a.clips[a.clip]
  const duration = current?.duration ?? 0
  const [shown, setShown] = useState(0)
  const dragging = useRef(false)

  // Follows the clip while it plays; a slider being dragged keeps its own value.
  useEffect(() => {
    if (!dragging.current) setShown(a.time.current)
    if (!a.playing) return
    const id = setInterval(() => {
      if (!dragging.current) setShown(a.time.current)
    }, 100)
    return () => clearInterval(id)
  }, [a.time, a.playing, a.clip])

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
      {a.clips.length > 0 && (
        <select value={a.clip} onChange={(e) => a.onClip(Number(e.target.value))} aria-label="Animation clip" title="Which animation clip plays, and how long it is">
          {runs(a.clips).map((run) => {
            const options = run.items.map(({ c, i }) => (
              <option key={i} value={i}>
                {clipOptionLabel(c.name, i, c.duration, c.isStatic)}
              </option>
            ))
            return run.label ? (
              <optgroup key={run.items[0].i} label={run.label}>
                {options}
              </optgroup>
            ) : (
              options
            )
          })}
        </select>
      )}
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
      {lib && <ClipLibrary lib={lib} />}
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

/** The clips in runs of the same source, so each run can sit under its own heading in the list. */
function runs(clips: ClipInfo[]): { label: string | undefined; items: { c: ClipInfo; i: number }[] }[] {
  const out: { label: string | undefined; items: { c: ClipInfo; i: number }[] }[] = []
  const any = clips.some((c) => c.group)
  clips.forEach((c, i) => {
    const label = any ? (c.group ?? 'This file') : undefined
    const last = out[out.length - 1]
    if (last && last.label === label) last.items.push({ c, i })
    else out.push({ label, items: [{ c, i }] })
  })
  return out
}

function ClipLibrary({ lib }: { lib: ClipLibraryView }) {
  const used = lib.matches.filter((m) => m.used).length
  const unused = lib.matches.length - used
  return (
    <details className="gg-vp-lib">
      <summary title="Animation files in this project that fit this model's skeleton">{`From other files: ${used} of ${lib.matches.length} used`}</summary>
      <div className="gg-vp-lib-body">
        <label className="gg-vp-check" title="Matching files in the model's own folder play without asking. This is saved for the whole project.">
          <input type="checkbox" aria-label="Use matching animations automatically" checked={lib.autoUse} disabled={!lib.canSave} onChange={(e) => lib.onAutoUse(e.target.checked)} /> Use matching animations automatically
        </label>
        {unused > 0 && (
          <button type="button" onClick={lib.onUseAll}>
            Use all matches
          </button>
        )}
        <ul>
          {lib.matches.map((m) => (
            <li key={m.fileId}>
              <span title={m.relPath}>{m.label}</span>{' '}
              <span className="gg-vp-lib-kind">{`${m.kind === 'exact' ? 'exact match' : 'suggested'} · ${m.clipCount} ${m.clipCount === 1 ? 'clip' : 'clips'}${m.failed ? ' · could not be read' : ''}`}</span>{' '}
              <button type="button" aria-label={`${m.used ? 'Not these' : 'Use these'}: ${m.label}`} onClick={() => lib.onChoose(m.fileId, m.used ? 'reject' : 'use')}>
                {m.used ? 'Not these' : 'Use these'}
              </button>
            </li>
          ))}
          {lib.missing.map((m) => (
            <li key={m.relPath + m.name} title={m.relPath}>
              {m.name || m.relPath} <span className="gg-vp-lib-kind">missing</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
