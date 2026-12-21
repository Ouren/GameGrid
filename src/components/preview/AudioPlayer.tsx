'use client'

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { usePrefs } from '@/prefs/PrefsProvider'
import { audioFactRows, type AudioSource } from '@/preview/audio'
import { clampVolume, keySeek, loopJump, spokenPosition } from '@/preview/audioPlayback'
import {
  decodeClientWaveform,
  formatDbfs,
  summarizeServerPeaks,
  type ClientAudioMetrics,
} from '@/preview/audioWaveform'
import type { PlayState, SyncBus } from '@/preview/sync'
import { formatTime } from '@/preview/videoTime'

import { ViewerBar, type ViewerShortcut } from './ViewerBar'

export const UNPLAYABLE_AUDIO = "this audio format can't be played here"
const AUDIO_SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Space', action: 'Play or pause (while player has focus)' },
  { keys: '← / →', action: 'Seek 1 second (on position slider)' },
  { keys: 'PgUp / PgDn', action: 'Seek 10 seconds (on position slider)' },
  { keys: 'Home / End', action: 'Jump to start or end (on position slider)' },
]
/** While playing, positions closer than this are left alone, so two synced players do not keep seeking. */
const SYNC_TOLERANCE_S = 0.08
/** Read by screen readers, not shown. */
const HIDDEN: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

/**
 * The saved volume from the profile's preferences, so it carries from file to file. Outside the
 * provider (tests, posters) it is the quiet default and is not saved.
 */
function useAudioVolume(): { saved: number; save: ((v: number) => void) | undefined } {
  try {
    // usePrefs reads a context and throws when there is no provider; the hook order stays the same either way.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a try/catch around one context read; see above
    const { prefs, set } = usePrefs()
    return { saved: clampVolume(prefs.audio?.volume), save: (volume) => set('audio', { volume }) }
  } catch {
    return { saved: clampVolume(undefined), save: undefined }
  }
}

function applyPlayState(el: HTMLAudioElement, state: PlayState): void {
  const end = Number.isFinite(el.duration) ? el.duration : state.time
  const time = Math.min(state.time, end)
  if (Math.abs(el.currentTime - time) > (state.playing ? SYNC_TOLERANCE_S : 0.001)) el.currentTime = time
  if (state.playing) void el.play().catch(() => {})
  else el.pause()
}

/** The facts the analyzer read. `changed`: row keys to mark (compare). */
export function AudioFactsList({ source, changed }: { source: AudioSource; changed?: Set<string> }) {
  const rows = source.facts ? audioFactRows(source.facts) : []
  if (!rows.length) return null
  return (
    <dl data-testid="audio-facts" style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 12px', margin: '8px 0 0' }}>
      {rows.map((r) => {
        const differs = changed?.has(r.key) ?? false
        return (
          <div key={r.key} data-testid="audio-fact" data-key={r.key} data-changed={differs ? 'true' : undefined} style={{ display: 'contents', fontWeight: differs ? 600 : undefined }}>
            <dt>{r.label}</dt>
            <dd style={{ margin: 0 }}>
              {r.value}
              {differs ? <span style={HIDDEN}> (differs)</span> : null}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

const AUDIO_RATES = [0.5, 1, 1.5, 2] as const
const MAX_WAVEFORM_CACHE = 48
const clientWaveformCache = new Map<string, ClientAudioMetrics>()

function cacheWaveform(url: string, metrics: ClientAudioMetrics): void {
  if (clientWaveformCache.size >= MAX_WAVEFORM_CACHE) {
    const oldest = clientWaveformCache.keys().next().value
    if (oldest !== undefined) clientWaveformCache.delete(oldest)
  }
  clientWaveformCache.set(url, metrics)
}

/** Static waveform paths clipped cleanly by progress (2–3 SVG paths instead of 128–256 rect nodes per frame). */
const Waveform = memo(function Waveform({
  peaks,
  progress,
  loop,
  clippedBins,
  onSeek,
}: {
  peaks: number[]
  progress: number
  loop?: { from: number; to: number }
  clippedBins?: ReadonlySet<number>
  onSeek?: (fraction: number) => void
}) {
  const n = peaks.length
  const clipId = useId()
  const { allPath, clippedPath } = useMemo(() => {
    const allParts: string[] = []
    const clipParts: string[] = []
    for (let i = 0; i < n; i++) {
      const h = Math.max(1, (peaks[i]! / 255) * 30)
      const x = (i + 0.1).toFixed(2)
      const y = (32 - h).toFixed(2)
      const d = `M${x},${y}h0.8v${(h * 2).toFixed(2)}h-0.8z`
      allParts.push(d)
      if (clippedBins?.has(i)) clipParts.push(d)
    }
    return { allPath: allParts.join(''), clippedPath: clipParts.join('') }
  }, [peaks, n, clippedBins])

  const playedW = progress * n
  return (
    <svg
      aria-hidden="true"
      data-testid="audio-waveform"
      viewBox={`0 0 ${n} 64`}
      preserveAspectRatio="none"
      onPointerDown={
        onSeek
          ? (e) => {
              if (e.button !== 0) return
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 0) return
              const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
              onSeek(frac)
            }
          : undefined
      }
      style={{ display: 'block', width: '100%', height: 64, cursor: onSeek ? 'pointer' : undefined }}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={0} y={0} width={playedW} height={64} />
        </clipPath>
      </defs>
      {loop ? <rect x={loop.from * n} y={0} width={(loop.to - loop.from) * n} height={64} fill="currentColor" opacity={0.1} /> : null}
      <path d={allPath} fill="currentColor" opacity={0.45} />
      {playedW > 0 ? <path d={allPath} fill="var(--mantine-primary-color-filled, #3b6fd6)" clipPath={`url(#${clipId})`} /> : null}
      {clippedPath ? <path d={clippedPath} fill="#dc2626" /> : null}
      <line x1={playedW} y1={0} x2={playedW} y2={64} stroke="var(--mantine-primary-color-filled, #3b6fd6)" strokeWidth={0.8} opacity={0.85} />
    </svg>
  )
})

/**
 * The browser's own <audio>, with our controls: play/pause, a scrubber, a time readout, loop, a loop
 * region when the file states one, sound on/off and volume. It never plays by itself: only a click, a
 * key, or (compare) the other pane's user action starts it. The volume starts at the profile's saved
 * value (25% on first use) and only the user's slider changes it. `audible: false` (compare's A/B
 * listen) keeps it playing in step but silent.
 */
export function AudioPlayer({
  source,
  onRendered,
  sync,
  audible = true,
  changedFacts,
}: {
  source: AudioSource
  onRendered: () => void
  sync?: SyncBus<PlayState>
  audible?: boolean
  /** Compare: the fact rows that differ from the other version. */
  changedFacts?: Set<string>
}) {
  const ref = useRef<HTMLAudioElement>(null)
  const [id] = useState(() => Symbol('audio'))
  const volumePref = useAudioVolume()
  const [failed, setFailed] = useState(source.playable === false)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [loopRegion, setLoopRegion] = useState(false)
  const [sound, setSound] = useState(true)
  const [volume, setVolume] = useState(volumePref.saved)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(source.durationS ?? 0)
  const [waveformState, setWaveformState] = useState<{
    key: string
    metrics: ClientAudioMetrics | null
    decoding: boolean
  }>({ key: '', metrics: null, decoding: false })
  const waveformCacheKey = source.cacheKey ? `${source.url}#${source.cacheKey}` : source.url
  const needsClientWaveform = !source.peaks && source.playable !== false && !failed
  const clientMetrics = needsClientWaveform && waveformState.key === waveformCacheKey ? waveformState.metrics : null
  const decoding = needsClientWaveform && waveformState.key === waveformCacheKey ? waveformState.decoding : false

  useEffect(() => {
    if (!needsClientWaveform) return
    const ctrl = new AbortController()
    void (async () => {
      const cached = clientWaveformCache.get(waveformCacheKey)
      if (cached) {
        if (!ctrl.signal.aborted) {
          setWaveformState({ key: waveformCacheKey, metrics: cached, decoding: false })
        }
        return
      }
      if (!ctrl.signal.aborted) {
        setWaveformState({ key: waveformCacheKey, metrics: null, decoding: true })
      }
      const result = await decodeClientWaveform(source.url, ctrl.signal)
      if (ctrl.signal.aborted) return
      if (result) {
        cacheWaveform(waveformCacheKey, result)
        setWaveformState({ key: waveformCacheKey, metrics: result, decoding: false })
      } else {
        setWaveformState({ key: waveformCacheKey, metrics: null, decoding: false })
      }
    })()
    return () => ctrl.abort()
  }, [needsClientWaveform, source.url, waveformCacheKey])

  // The element's volume and speed are set before anything can play, and follow the controls.
  useEffect(() => {
    if (ref.current) ref.current.volume = volume
  }, [volume, failed])
  useEffect(() => {
    if (ref.current) ref.current.playbackRate = playbackRate
  }, [playbackRate, failed])
  useEffect(() => {
    if (ref.current) ref.current.muted = !sound || !audible
  }, [sound, audible, failed])
  // What `audible` was at the last commit. React runs every effect cleanup before any new effect, so
  // the sync cleanup below still sees the value from before the change that removed the channel.
  const wasAudible = useRef(audible)
  useEffect(() => {
    wasAudible.current = audible
  }, [audible])

  const loaded = useCallback(() => {
    const el = ref.current
    if (!el) return
    if (Number.isFinite(el.duration)) setDuration(el.duration)
    onRendered()
  }, [onRendered])

  // The element can load or fail before React attaches its handlers.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.error) queueMicrotask(() => setFailed(true))
    else if (el.readyState >= 1) queueMicrotask(loaded)
  }, [loaded])

  // While playing: keep to the loop region every frame and throttle React state updates to ~15 Hz.
  useEffect(() => {
    const el = ref.current
    if (!el || !playing) return
    let handle = 0
    let lastReported = -1
    const tick = () => {
      const back = loopJump(el.currentTime, source.loop, loopRegion)
      if (back !== undefined) el.currentTime = back
      const cur = el.currentTime
      if (Math.abs(cur - lastReported) >= 0.06 || lastReported < 0) {
        lastReported = cur
        setTime(cur)
      }
      handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [playing, loopRegion, source.loop])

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
      // A pane kept silent by compare's A / B listen was only playing to stay in step. Once the
      // channel goes (Synced views off), it stops: it must never become audible by itself.
      if (!wasAudible.current) start?.pause()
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
    el.currentTime = to
    setTime(to)
    publish({ playing: !el.paused, time: to })
  }
  const changeVolume = (v: number) => {
    const next = clampVolume(v)
    setVolume(next)
    volumePref.save?.(next)
  }

  /** Space plays and pauses while focus is in the player, except on its buttons, checkboxes, or open dialogs. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== ' ') return
    const t = e.target as HTMLElement
    if (t.tagName === 'BUTTON' || t.tagName === 'SELECT' || (t instanceof HTMLInputElement && t.type === 'checkbox')) return
    if (t.closest('[role="dialog"]')) return
    e.preventDefault()
    toggle()
  }
  const onScrubKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const to = keySeek(e.key, time, duration)
    if (to === undefined) return
    e.preventDefault()
    seek(to)
  }

  const serverSummary = useMemo(
    () => (source.peaks ? summarizeServerPeaks(source.peaks) : null),
    [source.peaks],
  )
  const clippedSet = useMemo(
    () => new Set(clientMetrics ? clientMetrics.clippedBins : (serverSummary?.clippedBins ?? [])),
    [clientMetrics, serverSummary],
  )
  const handleWaveformSeek = useCallback(
    (frac: number) => seek(frac * duration),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seek only closes over stable refs/state setters
    [duration],
  )
  if (failed)
    return (
      <div data-testid="audio-player" data-failed="true">
        <p role="alert">Sorry, {UNPLAYABLE_AUDIO}.</p>
        <AudioFactsList source={source} changed={changedFacts} />
      </div>
    )
  const progress = duration > 0 ? Math.min(1, time / duration) : 0
  const loopMark = source.loop && duration > 0 ? { from: source.loop.startS / duration, to: Math.min(1, source.loop.endS / duration) } : undefined
  const effectivePeaks = source.peaks ?? clientMetrics?.peaks
  const peakDbfs = clientMetrics ? clientMetrics.peakDbfs : (serverSummary?.peakDbfs ?? null)
  const rmsDbfs = clientMetrics?.rmsDbfs ?? null
  const clippedSamples = clientMetrics?.clippedSamples ?? 0
  const hasClipping = clippedSet.size > 0
  return (
    <div data-testid="audio-player" role="group" aria-label="Audio player" onKeyDown={onKeyDown}>
      <audio
        ref={ref}
        src={source.url}
        preload="metadata"
        loop={loop && !loopRegion}
        onLoadedMetadata={loaded}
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
      {effectivePeaks && effectivePeaks.length > 0 ? (
        <Waveform
          peaks={effectivePeaks}
          progress={progress}
          loop={loopMark}
          clippedBins={clippedSet}
          onSeek={duration > 0 ? handleWaveformSeek : undefined}
        />
      ) : null}
      {peakDbfs !== null ? (
        <div
          data-testid="audio-meter"
          style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', marginTop: 2 }}
        >
          Peak {formatDbfs(peakDbfs)}
          {rmsDbfs !== null ? ` · RMS ${formatDbfs(rmsDbfs)}` : ''}
          {hasClipping ? (
            <span style={{ color: 'var(--mantine-color-error, #dc2626)', fontWeight: 600 }}>
              {' · '}Clipping{clippedSamples > 0 ? ` (${clippedSamples} samples)` : ''}
            </span>
          ) : null}
        </div>
      ) : decoding ? (
        <div
          data-testid="audio-meter"
          style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', marginTop: 2 }}
        >
          Generating waveform…
        </div>
      ) : null}
      <input
        type="range"
        min={0}
        max={duration || 0}
        step="any"
        value={Math.min(time, duration || 0)}
        onChange={(e) => seek(Number(e.target.value))}
        onKeyDown={onScrubKey}
        aria-label="Audio position"
        aria-valuetext={spokenPosition(time, duration)}
        style={{ width: '100%' }}
      />
      <ViewerBar
        ariaLabel="Audio controls"
        testId="audio-controls-bar"
        shortcuts={AUDIO_SHORTCUTS}
        shortcutsTitle="Audio shortcuts"
        shortcutsLabel="Audio keyboard shortcuts"
        shortcutsNotes={
          source.loop
            ? ['Loop region repeats the loop the file states: close to how an engine loops it, not exact.']
            : undefined
        }
        shortcutsTriggerTestId="audio-shortcuts-trigger"
        shortcutsPopoverTestId="audio-shortcuts-popover"
        style={{ gap: 12, marginTop: 4 }}
      >
        <button type="button" onClick={toggle} aria-label={playing ? 'Pause audio' : 'Play audio'}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <span data-testid="audio-readout">
          {formatTime(time)} / {formatTime(duration)}
        </span>
        <label>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop
        </label>
        {source.loop ? (
          <label>
            <input type="checkbox" checked={loopRegion} onChange={(e) => setLoopRegion(e.target.checked)} /> Loop region
          </label>
        ) : null}
        <label>
          <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} /> Sound
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Volume
          <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => changeVolume(Number(e.target.value))} aria-valuetext={`${Math.round(volume * 100)}%`} data-testid="audio-volume" />
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          Speed
          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            aria-label="Playback speed"
            data-testid="audio-speed"
          >
            {AUDIO_RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>
      </ViewerBar>
      {source.facts?.durationEstimated ? (
        <Hint>The length is estimated: this MP3 has no length header.</Hint>
      ) : null}
      <AudioFactsList source={source} changed={changedFacts} />
    </div>
  )
}
