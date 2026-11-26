/**
 * The view modes and the brightness of the .map viewer (docs/engines/quake.md §2.7): part of the
 * display settings panel.
 */
import { useId } from 'react'

import type { RenderMode } from './level'
import { fullWidthSlider } from './uiStyles'

export const BRIGHTNESS = { min: 0.5, max: 2.5, step: 0.05 } as const

/** The CSS filter of the canvas; none at all when nothing is changed. */
export const brightnessFilter = (brightness: number): string | undefined => (brightness === 1 ? undefined : `brightness(${brightness})`)

const MODES: { mode: RenderMode; label: string; tip: string }[] = [
  { mode: 'textured', label: 'Textured', tip: 'The level with its textures' },
  { mode: 'flat', label: 'Flat shaded', tip: 'Plain surfaces, shaded by the way they face, so the shapes stand out' },
  { mode: 'wireframe', label: 'Wireframe', tip: 'Edges only, as triangles. On a very large level this takes more memory' },
]

interface Props {
  mode: RenderMode
  onMode: (mode: RenderMode) => void
  brightness: number
  onBrightness: (brightness: number) => void
}

export function ViewModeControls({ mode, onMode, brightness, onBrightness }: Props) {
  const name = useId()
  const percent = `${Math.round(brightness * 100)}%`
  return (
    <fieldset data-testid="quake-view-mode">
      <legend>View</legend>
      {MODES.map((each) => (
        <label key={each.mode} className="gg-vp-check" title={each.tip}>
          <input type="radio" name={name} data-testid={`quake-mode-${each.mode}`} checked={mode === each.mode} onChange={() => onMode(each.mode)} />
          {each.label}
        </label>
      ))}
      <label style={{ display: 'block' }} title="How bright the picture is shown">
        <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>Brightness</span>
          <span aria-hidden="true">{percent}</span>
        </span>
        <input
          type="range"
          data-testid="quake-brightness"
          aria-label="Brightness"
          aria-valuetext={percent}
          min={BRIGHTNESS.min}
          max={BRIGHTNESS.max}
          step={BRIGHTNESS.step}
          value={brightness}
          style={fullWidthSlider}
          onChange={(e) => onBrightness(Number(e.target.value))}
        />
      </label>
    </fieldset>
  )
}
