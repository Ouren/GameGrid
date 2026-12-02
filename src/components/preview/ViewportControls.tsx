'use client'

import { useState, type KeyboardEvent, type MouseEvent } from 'react'

import { LIGHTING_PRESETS, panelIsDefault, PRESET_LABELS, resetPanelControls, SHADOW_MODES, TONE_MAPPINGS, VIEW_MODES, type ViewportPrefs } from '@/preview/viewport'

import { GameIcon, type GameIconName } from '../app/GameIcon'
import { Tip } from '../app/Tip'

const VIEW_LABELS = { shaded: 'Shaded', wireframe: 'Wireframe', normals: 'Normals', uv: 'UV checker' } as const

export interface ViewportAnimation {
  clips: string[]
  clip: number
  playing: boolean
  onClip: (index: number) => void
  onPlaying: (playing: boolean) => void
}

function Toggle({ icon, label, tip, checked, onChange }: { icon: GameIconName; label: string; tip: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="gg-vp-tool">
      <GameIcon name={icon} size={24} />
      <Tip label={tip} position="bottom">
        <input type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      </Tip>
    </span>
  )
}

/** A slider's current value, for sighted users; screen readers get it from the slider itself. */
const Value = ({ children }: { children: string }) => <span aria-hidden="true"> {children}</span>

/**
 * Every 3D control, drawn over the viewport: a toolbar (top left), the settings panel (top right), the
 * animation bar (bottom left) and a line on how to move the camera. Everything but the animation is also
 * a user preference (`ViewportPrefs`); the settings page edits the same object. Changes apply live.
 * The overlays carry `gg-vp-` classes so a canvas screenshot can hide them.
 */
export function ViewportControls({ prefs, onChange, onResetView, animation }: { prefs: ViewportPrefs; onChange: (next: ViewportPrefs) => void; onResetView: () => void; animation?: ViewportAnimation }) {
  /** Said to screen readers after a reset; cleared by the next change so the same words can be said again. */
  const [note, setNote] = useState('')
  const emit = (next: ViewportPrefs) => {
    setNote('')
    onChange(next)
  }
  const set = (patch: Partial<ViewportPrefs>) => emit({ ...prefs, ...patch })
  const setLight = (patch: Partial<ViewportPrefs['lighting']>) => emit({ ...prefs, lighting: { ...prefs.lighting, ...patch } })
  const L = prefs.lighting
  /** Back to the defaults a new profile gets, for exactly this panel's controls. Saves like any other change. */
  const resetPanel = (e: MouseEvent<HTMLButtonElement>) => {
    // The button turns disabled and would drop focus, so focus moves to the panel's first control.
    e.currentTarget.closest('.gg-vp-panel-body')?.querySelector<HTMLElement>('select')?.focus()
    onChange(resetPanelControls(prefs))
    setNote('Lighting, camera and tone reset to defaults.')
  }
  /** Escape closes the panel and leaves focus on its button. */
  const onKeyDown = (e: KeyboardEvent<HTMLDetailsElement>) => {
    if (e.key !== 'Escape' || !e.currentTarget.open) return
    e.currentTarget.open = false
    e.currentTarget.querySelector('summary')?.focus()
  }
  return (
    <>
      <div className="gg-vp-bar gg-vp-tools" role="group" aria-label="Viewport tools">
        <Toggle icon="wireframe" label="Wireframe" tip="Wireframe: show the model's triangle edges" checked={prefs.viewMode === 'wireframe'} onChange={(on) => set({ viewMode: on ? 'wireframe' : 'shaded' })} />
        <Toggle icon="grid" label="Grid" tip="Grid: a floor grid to judge size and position" checked={prefs.grid} onChange={(grid) => set({ grid })} />
        <Toggle icon="axes" label="Axes" tip="Axes: X is red, Y is green, Z is blue" checked={prefs.axes} onChange={(axes) => set({ axes })} />
        <Tip label="Reset view: frame the whole model again" position="bottom">
          <button type="button" className="gg-vp-tool" onClick={onResetView} aria-label="Reset view">
            <GameIcon name="reset" size={24} />
          </button>
        </Tip>
        <select aria-label="View mode" title="How surfaces are drawn: shaded, wireframe, normals or UV checker" value={prefs.viewMode} onChange={(e) => set({ viewMode: e.target.value as typeof prefs.viewMode })}>
          {VIEW_MODES.map((m) => (
            <option key={m} value={m}>
              {VIEW_LABELS[m]}
            </option>
          ))}
        </select>
      </div>

      <details className="gg-vp-panel" data-testid="viewport-controls" onKeyDown={onKeyDown}>
        <summary title="Lighting, camera and rendering settings">
          <GameIcon name="controls" size={28} />
          <span className="gg-sr">Viewport and lighting</span>
        </summary>
        <div className="gg-vp-panel-body">
          <fieldset>
            <legend>Lighting</legend>
            <label className="gg-vp-field" title="The light setup around the model">
              <span aria-hidden="true">Preset</span>
              <select aria-label="Lighting preset" value={L.preset} onChange={(e) => setLight({ preset: e.target.value as typeof L.preset })}>
                {LIGHTING_PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {PRESET_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="gg-vp-field" title="Turn the lights around the model">
              <span>
                Rotation<Value>{`${L.rotationDeg}°`}</Value>
              </span>
              <input type="range" min={0} max={360} step={5} aria-label="Environment rotation" value={L.rotationDeg} onChange={(e) => setLight({ rotationDeg: Number(e.target.value) })} />
            </label>
            <label className="gg-vp-field" title="Contact: a soft patch under the model. Soft: cast shadows">
              <span>Shadows</span>
              <select aria-label="Shadows" value={L.shadows} onChange={(e) => setLight({ shadows: e.target.value as typeof L.shadows })}>
                {SHADOW_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m === 'none' ? 'Off' : m === 'contact' ? 'Contact' : 'Soft'}
                  </option>
                ))}
              </select>
            </label>
            <label className="gg-vp-check" title="A floor under the model">
              <input type="checkbox" aria-label="Ground plane" checked={L.ground} onChange={(e) => setLight({ ground: e.target.checked })} /> Ground
            </label>
            <label className="gg-vp-check" title="Draw the lighting environment behind the model">
              <input type="checkbox" aria-label="Show environment as background" checked={L.showEnvironment} onChange={(e) => setLight({ showEnvironment: e.target.checked })} /> Show environment
            </label>
          </fieldset>
          <fieldset>
            <legend>Camera and tone</legend>
            <label className="gg-vp-field" title="How bright the picture is">
              <span>
                Exposure<Value>{prefs.exposure.toFixed(1)}</Value>
              </span>
              <input type="range" min={0.1} max={4} step={0.1} aria-label="Exposure" value={prefs.exposure} onChange={(e) => set({ exposure: Number(e.target.value) })} />
            </label>
            <label className="gg-vp-field" title="Field of view: low flattens perspective, high widens it">
              <span>
                FOV<Value>{`${prefs.fov}°`}</Value>
              </span>
              <input type="range" min={15} max={100} step={1} aria-label="Field of view" value={prefs.fov} onChange={(e) => set({ fov: Number(e.target.value) })} />
            </label>
            <label className="gg-vp-field" title="How very bright light is fitted to the screen">
              <span>Tone mapping</span>
              <select aria-label="Tone mapping" value={prefs.toneMapping} onChange={(e) => set({ toneMapping: e.target.value as typeof prefs.toneMapping })}>
                {TONE_MAPPINGS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
          <button type="button" className="gg-vp-reset" disabled={panelIsDefault(prefs)} onClick={resetPanel} title="Put Lighting, Camera and tone back to their defaults. Reset view moves the camera.">
            Reset to defaults
          </button>
          <span className="gg-sr" role="status">
            {note}
          </span>
        </div>
      </details>

      {animation && animation.clips.length > 0 && (
        <div className="gg-vp-bar gg-vp-anim" role="group" aria-label="Animation">
          <Tip label={animation.playing ? 'Pause the animation' : 'Play the animation'}>
            <button type="button" className="gg-vp-tool" onClick={() => animation.onPlaying(!animation.playing)} aria-label={animation.playing ? 'Pause animation' : 'Play animation'}>
              <GameIcon name={animation.playing ? 'pause' : 'play'} size={24} />
            </button>
          </Tip>
          <select value={animation.clip} onChange={(e) => animation.onClip(Number(e.target.value))} aria-label="Animation clip" title="Which animation clip plays">
            {animation.clips.map((name, i) => (
              <option key={i} value={i}>
                {name || `Clip ${i + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      <p className="gg-vp-hint">Drag: rotate · Right-drag: pan · Scroll: zoom</p>
    </>
  )
}
