'use client'

import { LIGHTING_PRESETS, PRESET_LABELS, SHADOW_MODES, TONE_MAPPINGS, VIEW_MODES, type ViewportPrefs } from '@/preview/viewport'

const VIEW_LABELS = { shaded: 'Shaded', wireframe: 'Wireframe', normals: 'Normals', uv: 'UV checker' } as const

/**
 * Compact in-viewer controls for the quick settings. Everything here is also a user preference
 * (`ViewportPrefs`); the full settings page edits the same object. Changes apply live.
 */
export function ViewportControls({ prefs, onChange, onResetView }: { prefs: ViewportPrefs; onChange: (next: ViewportPrefs) => void; onResetView: () => void }) {
  const set = (patch: Partial<ViewportPrefs>) => onChange({ ...prefs, ...patch })
  const setLight = (patch: Partial<ViewportPrefs['lighting']>) => onChange({ ...prefs, lighting: { ...prefs.lighting, ...patch } })
  const L = prefs.lighting
  const row = { display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 } as const
  return (
    <details style={{ marginTop: 8 }} data-testid="viewport-controls">
      <summary>Viewport and lighting</summary>
      <div style={row}>
        <label>
          Lighting{' '}
          <select aria-label="Lighting preset" value={L.preset} onChange={(e) => setLight({ preset: e.target.value as typeof L.preset })}>
            {LIGHTING_PRESETS.map((p) => (
              <option key={p} value={p}>
                {PRESET_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rotation{' '}
          <input type="range" min={0} max={360} step={5} aria-label="Environment rotation" value={L.rotationDeg} onChange={(e) => setLight({ rotationDeg: Number(e.target.value) })} />
        </label>
        <label>
          Shadows{' '}
          <select aria-label="Shadows" value={L.shadows} onChange={(e) => setLight({ shadows: e.target.value as typeof L.shadows })}>
            {SHADOW_MODES.map((m) => (
              <option key={m} value={m}>
                {m === 'none' ? 'Off' : m === 'contact' ? 'Contact' : 'Soft'}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" aria-label="Ground plane" checked={L.ground} onChange={(e) => setLight({ ground: e.target.checked })} /> Ground
        </label>
        <label>
          <input type="checkbox" aria-label="Show environment as background" checked={L.showEnvironment} onChange={(e) => setLight({ showEnvironment: e.target.checked })} /> Show environment
        </label>
      </div>
      <div style={row}>
        <label>
          View{' '}
          <select aria-label="View mode" value={prefs.viewMode} onChange={(e) => set({ viewMode: e.target.value as typeof prefs.viewMode })}>
            {VIEW_MODES.map((m) => (
              <option key={m} value={m}>
                {VIEW_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" aria-label="Grid" checked={prefs.grid} onChange={(e) => set({ grid: e.target.checked })} /> Grid
        </label>
        <label>
          <input type="checkbox" aria-label="Axes" checked={prefs.axes} onChange={(e) => set({ axes: e.target.checked })} /> Axes
        </label>
        <label>
          Exposure{' '}
          <input type="range" min={0.1} max={4} step={0.1} aria-label="Exposure" value={prefs.exposure} onChange={(e) => set({ exposure: Number(e.target.value) })} />
        </label>
        <label>
          FOV{' '}
          <input type="range" min={15} max={100} step={1} aria-label="Field of view" value={prefs.fov} onChange={(e) => set({ fov: Number(e.target.value) })} />
        </label>
        <label>
          Tone mapping{' '}
          <select aria-label="Tone mapping" value={prefs.toneMapping} onChange={(e) => set({ toneMapping: e.target.value as typeof prefs.toneMapping })}>
            {TONE_MAPPINGS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={onResetView} aria-label="Reset view">
          Reset view
        </button>
      </div>
    </details>
  )
}
