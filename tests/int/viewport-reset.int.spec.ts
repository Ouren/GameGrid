/**
 * "Reset to defaults" in the 3D viewer's Lighting and Camera and tone panel (src/preview/viewport.ts):
 * it resets exactly the panel's controls to the defaults a new profile gets, and nothing else.
 */
import { describe, expect, it } from 'vitest'

import { DEFAULT_PREFS } from '@/prefs/schema'
import { defaultViewport, panelControls, panelIsDefault, parseViewport, resetPanelControls, type ViewportPrefs } from '@/preview/viewport'

/** Every control in the panel moved off its default, one at a time. */
const CHANGES: Record<string, (p: ViewportPrefs) => ViewportPrefs> = {
  'lighting preset': (p) => ({ ...p, lighting: { ...p.lighting, preset: 'outdoor' } }),
  'lighting source': (p) => ({ ...p, lighting: { ...p.lighting, source: 'studio' } }),
  rotation: (p) => ({ ...p, lighting: { ...p.lighting, rotationDeg: 90 } }),
  'env intensity': (p) => ({ ...p, lighting: { ...p.lighting, envIntensity: 1.8 } }),
  'background blur': (p) => ({ ...p, lighting: { ...p.lighting, backgroundBlur: 0.6 } }),
  shadows: (p) => ({ ...p, lighting: { ...p.lighting, shadows: 'none' } }),
  ground: (p) => ({ ...p, lighting: { ...p.lighting, ground: false } }),
  environment: (p) => ({ ...p, lighting: { ...p.lighting, showEnvironment: true } }),
  exposure: (p) => ({ ...p, exposure: 2.5 }),
  fov: (p) => ({ ...p, fov: 80 }),
  'tone mapping': (p) => ({ ...p, toneMapping: 'aces' }),
}

/** Settings the panel must leave alone. */
const OTHERS = (p: ViewportPrefs): ViewportPrefs => ({
  ...p,
  viewMode: 'wireframe',
  grid: false,
  axes: true,
  orbitSpeed: 2,
  invertZoom: true,
  background: { mode: 'solid', color: '#112233', color2: '#445566' },
  fly: { ...p.fly, speed: 3 },
})

const withoutPanel = ({ lighting: _l, exposure: _e, fov: _f, toneMapping: _t, ...rest }: ViewportPrefs) => rest

describe('viewport panel reset', () => {
  it('knows when everything is already at its default', () => {
    expect(panelIsDefault(defaultViewport())).toBe(true)
    expect(panelIsDefault(parseViewport(undefined))).toBe(true)
    expect(panelIsDefault(OTHERS(defaultViewport()))).toBe(true) // other settings do not count
  })

  for (const [name, change] of Object.entries(CHANGES)) {
    it(`${name} off its default enables the reset, and the reset undoes it`, () => {
      const changed = change(defaultViewport())
      expect(panelIsDefault(changed)).toBe(false)
      const reset = resetPanelControls(changed)
      expect(panelIsDefault(reset)).toBe(true)
      expect(reset).toEqual(defaultViewport())
    })
  }

  it('resets every panel control at once and keeps all other settings', () => {
    const moved = OTHERS(Object.values(CHANGES).reduce((p, change) => change(p), defaultViewport()))
    const reset = resetPanelControls(moved)
    expect(panelControls(reset)).toEqual(panelControls(defaultViewport()))
    expect(withoutPanel(reset)).toEqual(withoutPanel(moved))
  })

  it('goes to the same values as a new profile and as Settings > 3D viewport reset', () => {
    const moved = Object.values(CHANGES).reduce((p, change) => change(p), defaultViewport())
    expect(panelControls(resetPanelControls(moved))).toEqual(panelControls(DEFAULT_PREFS.viewport))
  })

  it('does not change the object it is given', () => {
    const moved = CHANGES.exposure!(defaultViewport())
    const before = JSON.stringify(moved)
    resetPanelControls(moved)
    expect(JSON.stringify(moved)).toBe(before)
  })
})
