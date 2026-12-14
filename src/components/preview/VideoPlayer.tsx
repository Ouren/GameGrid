'use client'

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { Tip } from '@/components/app/Tip'
import type { PlayState, SyncBus } from '@/preview/sync'
import type { PreviewSource } from '@/preview/types'
import { formatTime, frameAt, stepTime, usableFps } from '@/preview/videoTime'

import { ViewerBar, type ViewerShortcut } from './ViewerBar'

type VideoSource = Extract<PreviewSource, { kind: 'video' }>

export const UNPLAYABLE = "this video format can't be played here"
const VIDEO_SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Click video / Space / K', action: 'Play or pause' },
  { keys: ', / .', action: 'Pause and step backward / forward one frame' },
  { keys: 'J / L', action: 'Seek -5s / +5s' },
  { keys: 'M', action: 'Mute or unmute sound' },
  { keys: '← / →', action: 'Scrub timeline (on position slider)' },
]
const VIDEO_RATES = [0.25, 0.5, 1, 1.5, 2] as const
const VIDEO_NOTES: readonly string[] = ['Video starts muted; tick Sound to turn audio on.']
/** While playing, positions closer than this are left alone, so two synced videos do not keep seeking. */
const SYNC_TOLERANCE_S = 0.08

/** Plain functions: they change the media element. */
function applyPlayState(el: HTMLVideoElement, state: PlayState): void {
  const end = Number.isFinite(el.duration) ? el.duration : state.time
  const time = Math.min(state.time, end)
  if (Math.abs(el.currentTime - time) > (state.playing ? SYNC_TOLERANCE_S : 0.001)) el.currentTime = time
  if (state.playing) void el.play().catch(() => {})
  else el.pause()
}

function seekTo(el: HTMLVideoElement, time: number): void {
  el.currentTime = time
}

/**
 * The browser's own <video>, with our controls: play/pause, scrubber, one-frame steps, a time and frame
 * readout and loop. Only the user's actions are published to `sync` (never media events), so two synced
 * players cannot echo each other. Videos start muted.
 */
export function VideoPlayer({ source, onRendered, onFrame, sync }: { source: VideoSource; onRendered: () => void; onFrame?: (i: number) => void; sync?: SyncBus<PlayState> }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [id] = useState(() => Symbol('video'))
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [muted, setMuted] = useState(true)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(source.durationS ?? 0)
  const fps = usableFps(source.fps)
  const frame = frameAt(time, fps)

  useEffect(() => {
    if (ref.current) ref.current.playbackRate = playbackRate
  }, [playbackRate, failed])

  useEffect(() => {
    onFrame?.(frame)
  }, [frame, onFrame])

  /** The first decoded frame. Audio without a picture means the video codec is not supported. */
  const loadedData = useCallback(() => {
    const el = ref.current
    if (!el) return
    if (el.videoWidth === 0) setFailed(true)
    else onRendered()
  }, [onRendered])

  // The element can load or fail before React attaches its handlers.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.error) queueMicrotask(() => setFailed(true))
    else if (el.readyState >= 2) queueMicrotask(loadedData)
  }, [loadedData])

  // While playing, follow every presented frame (requestVideoFrameCallback), or every screen refresh.
  useEffect(() => {
    const el = ref.current
    if (!el || !playing) return
    const perFrame = typeof el.requestVideoFrameCallback === 'function'
    let handle = 0
    const next = (fn: () => void) => (perFrame ? el.requestVideoFrameCallback(fn) : requestAnimationFrame(fn))
    const tick = () => {
      setTime(el.currentTime)
      handle = next(tick)
    }
    handle = next(tick)
    return () => {
      if (perFrame) el.cancelVideoFrameCallback(handle)
      else cancelAnimationFrame(handle)
    }
  }, [playing])

  useEffect(() => {
    if (!sync) return
    // The first player to subscribe sets the shared starting point.
    const start = ref.current
    if (!sync.last() && start) sync.publish(id, { playing: !start.paused, time: start.currentTime })
    const waiting = new AbortController()
    const unsubscribe = sync.subscribe(id, (state) => {
      const el = ref.current
      if (!el) return
      // Not ready to seek yet: apply once the metadata is in.
      if (el.readyState === 0) el.addEventListener('loadedmetadata', () => applyPlayState(el, sync.last() ?? state), { once: true, signal: waiting.signal })
      else applyPlayState(el, state)
    })
    return () => {
      waiting.abort()
      unsubscribe()
    }
  }, [sync, id])

  const publish = (next: PlayState) => sync?.publish(id, next)

  const toggle = () => {
    const el = ref.current
    if (!el) return
    const next = el.paused
    if (next) void el.play().catch(() => {})
    else el.pause()
    publish({ playing: next, time: el.currentTime })
  }
  const seek = (to: number) => {
    const el = ref.current
    if (!el) return
    seekTo(el, to)
    setTime(to)
    publish({ playing: !el.paused, time: to })
  }
  const step = (delta: number) => {
    const el = ref.current
    if (!el) return
    el.pause()
    const to = stepTime(el.currentTime, fps, delta, el.duration)
    seekTo(el, to)
    setTime(to)
    publish({ playing: false, time: to })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const t = e.target as HTMLElement
    if (t.tagName === 'BUTTON' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return
    if (t.closest('[role="dialog"]')) return
    const k = e.key.toLowerCase()
    if (e.key === ' ' || k === 'k') {
      e.preventDefault()
      toggle()
    } else if (e.key === ',') {
      e.preventDefault()
      step(-1)
    } else if (e.key === '.') {
      e.preventDefault()
      step(1)
    } else if (k === 'j') {
      e.preventDefault()
      seek(Math.max(0, time - 5))
    } else if (k === 'l') {
      e.preventDefault()
      const maxTime = duration > 0 ? duration : time + 5
      seek(Math.min(maxTime, time + 5))
    } else if (k === 'm') {
      e.preventDefault()
      setMuted((v) => !v)
    }
  }

  if (failed) return <p role="alert">Sorry, {UNPLAYABLE}.</p>
  return (
    <div data-testid="video-player" tabIndex={0} onKeyDown={onKeyDown} style={{ outline: 'none' }}>
      <video
        ref={ref}
        src={source.url}
        preload="auto"
        playsInline
        muted={muted}
        loop={loop}
        aria-label="Video preview"
        style={{ display: 'block', width: '100%', maxHeight: 480, background: '#000' }}
        onClick={toggle}
        onLoadedData={loadedData}
        onError={() => setFailed(true)}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d)) setDuration(d)
        }}
        onPlay={() => setPlaying(true)}
        onPause={(e) => {
          setPlaying(false)
          setTime(e.currentTarget.currentTime)
        }}
        onSeeked={(e) => setTime(e.currentTarget.currentTime)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      />
      <input
        type="range"
        min={0}
        max={duration || 0}
        step="any"
        value={Math.min(time, duration || 0)}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label="Video position"
        aria-valuetext={`${formatTime(time)}, frame ${frame}`}
        style={{ width: '100%' }}
      />
      <ViewerBar
        ariaLabel="Video controls"
        testId="video-controls-bar"
        shortcuts={VIDEO_SHORTCUTS}
        shortcutsTitle="Video controls"
        shortcutsLabel="Video controls and shortcuts"
        shortcutsNotes={VIDEO_NOTES}
        shortcutsTriggerTestId="video-shortcuts-trigger"
        shortcutsPopoverTestId="video-shortcuts-popover"
        style={{ gap: 12, marginTop: 4 }}
      >
        <button type="button" onClick={toggle} aria-label={playing ? 'Pause video' : 'Play video'}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <Tip label="Pause and go back one frame">
          <button type="button" onClick={() => step(-1)} aria-label="Previous frame">
            ◀ Frame
          </button>
        </Tip>
        <Tip label="Pause and go forward one frame">
          <button type="button" onClick={() => step(1)} aria-label="Next frame">
            Frame ▶
          </button>
        </Tip>
        <span data-testid="video-readout">
          {formatTime(time)} / {formatTime(duration)} · frame {frame} · {source.fps ? `${Number(fps.toFixed(3))} fps` : `${fps} fps assumed`}
        </span>
        <label>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} aria-label="Loop" /> Loop
        </label>
        <label>
          <input type="checkbox" checked={!muted} onChange={(e) => setMuted(!e.target.checked)} aria-label="Sound" /> Sound
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          Speed
          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            aria-label="Playback speed"
            data-testid="video-speed"
          >
            {VIDEO_RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>
      </ViewerBar>
      {!source.fps ? (
        <Hint>The frame rate is not known, so frame numbers and steps are estimates.</Hint>
      ) : null}
    </div>
  )
}
