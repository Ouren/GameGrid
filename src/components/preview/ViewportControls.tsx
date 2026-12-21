'use client'

import { useState, type KeyboardEvent, type MouseEvent } from 'react'

import { LIGHTING_PRESETS, LIGHTING_SOURCES, panelIsDefault, PRESET_LABELS, resetPanelControls, SHADOW_MODES, TONE_MAPPINGS, VIEW_MODE_LABELS, VIEW_MODES, type LightingSource, type ViewportPrefs } from '@/preview/viewport'

import { GameIcon, type GameIconName } from '../app/GameIcon'
import { Tip } from '../app/Tip'
import { ClipControls, type ViewportAnimation } from './ClipControls'
import { ViewerBar, type ViewerShortcut } from './ViewerBar'

export type { ViewportAnimation } from './ClipControls'

const VIEWPORT_SHORTCUTS: readonly ViewerShortcut[] = [
  { keys: 'Drag', action: 'Rotate camera' },
  { keys: 'Right-drag', action: 'Pan camera' },
  { keys: 'Scroll', action: 'Zoom in / out' },
  { keys: 'Esc', action: 'Close open settings panel' },
]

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
 * Every 3D control, drawn over the viewport: a toolbar (top left) with a compact `?` controls
 * popover, the settings panel (top right), and the animation bar (bottom left). Everything but the
 * animation is also a user preference (`ViewportPrefs`); the settings page edits the same object.
 * Changes apply live. The overlays carry `gg-vp-` classes and `data-vp-overlay` so a canvas
 * screenshot can hide them.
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
    e.preventDefault()
    e.currentTarget.open = false
    e.currentTarget.querySelector('summary')?.focus()
  }
  return (
    <>
      <ViewerBar
        variant="overlay"
        className="gg-vp-tools"
        ariaLabel="Viewport tools"
        shortcuts={VIEWPORT_SHORTCUTS}
        shortcutsTitle="3D viewport controls"
        shortcutsLabel="Viewport controls help"
        shortcutsTriggerTestId="viewport-shortcuts-trigger"
        shortcutsPopoverTestId="viewport-shortcuts-popover"
      >
        <Toggle icon="grid" label="Grid" tip="Grid: a floor grid to judge size and position" checked={prefs.grid} onChange={(grid) => set({ grid })} />
        <Toggle icon="axes" label="Axes" tip="Axes: X is red, Y is green, Z is blue" checked={prefs.axes} onChange={(axes) => set({ axes })} />
        <Tip label="Reset view: frame the whole model again" position="bottom">
          <button type="button" className="gg-vp-tool" onClick={onResetView} aria-label="Reset view">
            <GameIcon name="reset" size={24} />
          </button>
        </Tip>
        <select
          aria-label="View mode"
          title="How surfaces are drawn: shaded, wireframe, normals, UV, albedo, roughness, metalness, AO, or texel density"
          value={prefs.viewMode}
          onChange={(e) => set({ viewMode: e.target.value as typeof prefs.viewMode })}
        >
          {VIEW_MODES.map((m) => (
            <option key={m} value={m}>
              {VIEW_MODE_LABELS[m]}
            </option>
          ))}
        </select>
        {prefs.viewMode === 'texel-density' && (
          <div
            data-testid="texel-density-legend"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              padding: '0 6px',
              whiteSpace: 'nowrap',
            }}
          >
            <span>128</span>
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: 72,
                height: 8,
                borderRadius: 2,
                background: 'linear-gradient(90deg, #1d4ed8 0%, #06b6d4 25%, #22c55e 50%, #eab308 75%, #ef4444 100%)',
              }}
            />
            <span>512</span>
            <span>2048 px/m</span>
          </div>
        )}
      </ViewerBar>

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
            <label className="gg-vp-field" title="Choose between bundled CC0 HDRI skies and procedural studio softboxes">
              <span>Source</span>
              <select aria-label="Environment source" value={L.source ?? 'hdri'} onChange={(e) => setLight({ source: e.target.value as LightingSource })}>
                {LIGHTING_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {s === 'hdri' ? 'HDRI (CC0)' : 'Procedural studio'}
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
            <label className="gg-vp-field" title="Brightness of the sky/environment light">
              <span>
                Sky light<Value>{`${(L.envIntensity ?? 1).toFixed(1)}×`}</Value>
              </span>
              <input type="range" min={0.1} max={3} step={0.1} aria-label="Sky brightness" value={L.envIntensity ?? 1} onChange={(e) => setLight({ envIntensity: Number(e.target.value) })} />
            </label>
            <label className="gg-vp-field" title="Blur when drawing the sky as background">
              <span>
                Sky blur<Value>{`${Math.round((L.backgroundBlur ?? 0.15) * 100)}%`}</Value>
              </span>
              <input type="range" min={0} max={1} step={0.05} aria-label="Sky blur" value={L.backgroundBlur ?? 0.15} onChange={(e) => setLight({ backgroundBlur: Number(e.target.value) })} />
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

      {animation && (animation.clips.length > 0 || (animation.library?.matches.length ?? 0) > 0) && <ClipControls animation={animation} />}
    </>
  )
}
