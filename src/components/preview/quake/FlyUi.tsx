'use client'

/**
 * The fly camera's parts of the .map viewer (docs/engines/quake.md §4.5): the mode buttons, the
 * message over the picture, the visible list of controls and the camera settings.
 */
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

import { Tip } from '../../app/Tip'
import { REFUSED_TEXT } from './flyAnnounce'
import { FLY, type FlyMode } from './flyController'
import { flyKeyLabels } from './flyLabels'
import { fullWidthSlider } from './uiStyles'
import type { Fly } from './useFly'

// A text button in the icon toolbar. Pressed is shown by fill, border and underline, not by colour alone.
const button: CSSProperties = { width: 'auto', padding: '0 10px', whiteSpace: 'nowrap' }
const pressed: CSSProperties = { ...button, background: '#1c4f82', borderColor: '#74c0fc', textDecoration: 'underline', textUnderlineOffset: 4 }

function ToolButton({ testId, tip, on, onClick, children }: { testId: string; tip: string; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tip label={tip} position="bottom">
      <button type="button" className="gg-vp-tool" data-testid={testId} aria-pressed={on} style={on ? pressed : button} onClick={onClick}>
        {children}
      </button>
    </Tip>
  )
}

export function ModeButtons({ fly, spawns }: { fly: Fly; spawns: number }) {
  const { controller, mode } = fly
  return (
    <>
      <ToolButton testId="quake-fly" tip="Fly: look around with the mouse and move with the keys" on={mode !== 'orbit'} onClick={() => controller.fly()}>
        Fly
      </ToolButton>
      <ToolButton testId="quake-orbit" tip="Orbit: turn the view around the level" on={mode === 'orbit'} onClick={() => controller.orbit()}>
        Orbit
      </ToolButton>
      <ToolButton testId="quake-reset-spawn" tip={spawns ? 'Fly from the first player start' : 'Fly from the middle of the level: it has no player start'} onClick={() => controller.resetToSpawn()}>
        Reset to spawn
      </ToolButton>
      {spawns > 1 && (
        <ToolButton testId="quake-next-spawn" tip="Fly from the next player start" onClick={() => controller.nextSpawn()}>
          Next spawn
        </ToolButton>
      )}
    </>
  )
}

/** Over the picture, and it takes no clicks: they reach the picture and the buttons. */
export function FlyOverlay({ mode, refused }: { mode: FlyMode; refused: boolean }) {
  if (mode === 'orbit') return <p className="gg-vp-hint">Drag: rotate · Right-drag: pan · Scroll: zoom · Keys: arrows, + and − · Enter: fly</p>
  return (
    <p className="gg-vp-hint" data-testid="quake-fly-overlay" style={{ left: '50%', right: 'auto', bottom: 16, transform: 'translateX(-50%)', width: 'max-content', textAlign: 'center' }}>
      {mode === 'fly-locked' ? 'Press Esc to release the mouse' : 'Click or press Enter to look around'}
      {refused && mode === 'fly-paused' && (
        <>
          <br />
          {REFUSED_TEXT}
        </>
      )}
    </p>
  )
}

export function ControlsList({ id, fly, spawns }: { id: string; fly: Fly; spawns: number }) {
  const keys = flyKeyLabels(fly.layout)
  const rows: [string, string][] =
    fly.mode === 'orbit'
      ? [
          ['Rotate', 'drag, or the arrow keys'],
          ['Pan', 'right-drag'],
          ['Zoom', 'scroll, or + and −'],
          ['Fly', 'Enter on the 3D view, or the Fly button'],
        ]
      : [
          ['Move', keys.move],
          ['Up', keys.up],
          ['Down', keys.down],
          ['Faster', 'hold Shift'],
          ['Look', 'arrow keys, or the mouse after Enter or a click'],
          ['Speed', `${keys.slower} and ${keys.faster}, or the mouse wheel`],
          [spawns ? 'Back to spawn' : 'Back to the middle', keys.spawn],
          ...(spawns > 1 ? ([['Next spawn', keys.next]] as [string, string][]) : []),
          ['Say what is under the crosshair', keys.identify],
          ['Release the mouse', 'Esc'],
          ['Orbit view', 'Esc again, or the Orbit button'],
        ]
  return (
    <div id={id} data-testid="quake-controls">
      <p style={{ margin: 0, fontWeight: 700 }}>{fly.mode === 'orbit' ? 'Controls: orbit view' : 'Controls: fly camera'}</p>
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
        {rows.map(([what, how]) => (
          <li key={what}>
            {what}: {how}
          </li>
        ))}
      </ul>
      <p style={{ margin: '4px 0' }}>
        Keys work while the 3D view has focus. Tab leaves it.
        {fly.mode !== 'orbit' && ' Flying goes through walls. The ceiling cut applies to the orbit view only.'}
        {fly.mode !== 'orbit' && !keys.named && ' Keys are named as on a US keyboard.'}
      </p>
    </div>
  )
}

/** A slider that reports every step, and says when the value is settled (the native change event). */
function Slider({ testId, label, tip, shown, min, max, step, value, onLive, onCommit }: { testId: string; label: string; tip: string; shown: string; min: number; max: number; step: number; value: number; onLive: (value: number) => void; onCommit: () => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const commit = useRef(onCommit)
  useEffect(() => {
    commit.current = onCommit
  })
  useEffect(() => {
    const input = ref.current
    const settled = () => commit.current()
    input?.addEventListener('change', settled)
    return () => input?.removeEventListener('change', settled)
  }, [])
  return (
    <label style={{ display: 'block', marginBottom: 6 }} title={tip}>
      <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>{label}</span>
        <span aria-hidden="true">{shown}</span>
      </span>
      <input ref={ref} type="range" data-testid={testId} min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={shown} style={fullWidthSlider} onChange={(e) => onLive(Number(e.target.value))} />
    </label>
  )
}

export function FlySettingsPanel({ fly }: { fly: Fly }) {
  const { settings, change, commit } = fly
  return (
    <fieldset data-testid="quake-fly-panel" style={{ margin: '8px 0 0', minWidth: 0 }}>
      <legend>Fly camera</legend>
      <Slider testId="quake-fly-speed" tip="How fast the keys move the camera" label="Speed" shown={`×${Number(settings.speed.toFixed(2))}`} min={FLY.speedMin} max={FLY.speedMax} step={0.01} value={settings.speed} onLive={(speed) => change({ speed })} onCommit={commit} />
      <Slider testId="quake-fly-sensitivity" tip="How far the mouse turns the view" label="Mouse sensitivity" shown={`×${Number(settings.sensitivity.toFixed(1))}`} min={0.1} max={5} step={0.1} value={settings.sensitivity} onLive={(sensitivity) => change({ sensitivity })} onCommit={commit} />
      <Slider testId="quake-fly-fov" tip="How much of the level is in view, from top to bottom" label="Vertical field of view" shown={`${Math.round(settings.fov)}°`} min={50} max={100} step={1} value={settings.fov} onLive={(fov) => change({ fov })} onCommit={commit} />
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }} title="Moving the mouse forward looks down instead of up">
        <input
          type="checkbox"
          data-testid="quake-fly-invert"
          checked={settings.invertY}
          onChange={(e) => {
            change({ invertY: e.target.checked })
            commit()
          }}
        />
        Invert mouse Y
      </label>
    </fieldset>
  )
}
