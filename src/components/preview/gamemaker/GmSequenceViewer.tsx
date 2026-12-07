'use client'

import { useEffect, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

type SequenceSource = Extract<PreviewSource, { kind: 'gm-sequence' }>

const PLAYBACK_LABELS: Record<number, string> = {
  0: 'Play once',
  1: 'Loop',
  2: 'Ping-pong',
}

/**
 * Interactive timeline inspector for GameMaker Sequences (`$GMSequence`):
 * playback scrubber, Play/Pause respecting `playbackSpeed` & playback mode, and track summary.
 */
export function GmSequenceViewer({ source, onRendered }: { source: SequenceSource; onRendered: () => void }) {
  const length = Math.max(1, source.length || 60)
  const fps = Math.max(1, Math.min(120, source.playbackSpeed || 30))
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [dir, setDir] = useState<1 | -1>(1)

  useEffect(() => {
    onRendered()
  }, [onRendered])

  useEffect(() => {
    if (!playing) return
    const ms = Math.max(16, Math.round(1000 / fps))
    const timer = window.setInterval(() => {
      setFrame((cur) => {
        if (source.playback === 2) {
          const next = cur + dir
          if (next >= length) {
            setDir(-1)
            return length
          }
          if (next <= 0) {
            setDir(1)
            return 0
          }
          return next
        }
        const next = cur + 1
        if (next >= length) {
          if (source.playback === 0) {
            setPlaying(false)
            return length
          }
          return 0
        }
        return next
      })
    }, ms)
    return () => window.clearInterval(timer)
  }, [playing, fps, length, source.playback, dir])

  const pct = Math.min(100, Math.max(0, (frame / length) * 100))

  return (
    <div data-testid="gm-sequence-viewer" style={{ display: 'grid', gap: 12, padding: 12, border: '1px solid var(--mantine-color-default-border, #444)', borderRadius: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong>{source.name}</strong>
          <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
            {length} frames · {fps} {source.playbackSpeedType === 1 ? 'FPS' : 'u/s'} · {PLAYBACK_LABELS[source.playback] ?? 'Loop'}
            {source.xorigin !== undefined || source.yorigin !== undefined ? ` · origin (${source.xorigin ?? 0}, ${source.yorigin ?? 0})` : ''}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            data-testid="gm-sequence-play"
            onClick={() => {
              if (!playing && frame >= length) setFrame(0)
              setPlaying((p) => !p)
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <span data-testid="gm-sequence-frame" style={{ fontFamily: 'monospace', fontSize: 13 }}>
            {frame} / {length}
          </span>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 4 }}>
        <input
          type="range"
          min={0}
          max={length}
          value={frame}
          aria-label="Sequence frame scrubber"
          onChange={(e) => {
            setPlaying(false)
            setFrame(Number(e.target.value))
          }}
        />
        <div style={{ height: 6, borderRadius: 3, background: 'var(--mantine-color-default-hover, #333)', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--mantine-primary-color-filled, #3b82f6)' }} />
        </div>
      </div>

      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
          Tracks ({source.trackCount})
        </div>
        {source.tracks.length === 0 ? (
          <p style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', margin: 0 }}>No tracks recorded in this sequence.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
            {source.tracks.map((tr, i) => (
              <li
                key={`${i}-${tr.name}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '4px 8px',
                  borderRadius: 4,
                  background: 'var(--mantine-color-default-hover, rgba(255,255,255,0.04))',
                  fontSize: 12,
                }}
              >
                <span>
                  <strong>{tr.name}</strong> <span style={{ color: 'var(--mantine-color-dimmed)' }}>({tr.trackType})</span>
                </span>
                <span style={{ fontFamily: 'monospace', color: 'var(--mantine-color-dimmed)' }}>
                  {tr.keyframes} {tr.keyframes === 1 ? 'keyframe' : 'keyframes'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
