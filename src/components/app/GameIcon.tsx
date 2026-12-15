import React from 'react'

import anticlockwise from './icons/anticlockwise-rotation.svg'
import backwardTime from './icons/backward-time.svg'
import calendar from './icons/calendar.svg'
import checklist from './icons/checklist.svg'
import cog from './icons/cog.svg'
import cube from './icons/cube.svg'
import files from './icons/files.svg'
import floorGrid from './icons/floor-grid.svg'
import flag from './icons/flag-objective.svg'
import gears from './icons/gears.svg'
import healthNormal from './icons/health-normal.svg'
import help from './icons/help.svg'
import house from './icons/house.svg'
import lightBulb from './icons/light-bulb.svg'
import magnifyingGlass from './icons/magnifying-glass.svg'
import move from './icons/move.svg'
import openFolder from './icons/open-folder.svg'
import pauseButton from './icons/pause-button.svg'
import person from './icons/person.svg'
import playButton from './icons/play-button.svg'
import priceTag from './icons/price-tag.svg'
import scales from './icons/scales.svg'
import stack from './icons/stack.svg'
import warning from './icons/warning.svg'
import wireframeGlobe from './icons/wireframe-globe.svg'

const ICONS = {
  reset: anticlockwise,
  history: backwardTime,
  calendar,
  grid: floorGrid,
  tasks: checklist,
  settings: cog,
  asset: cube,
  files,
  milestone: flag,
  controls: gears,
  health: healthNormal,
  help,
  home: house,
  hint: lightBulb,
  audit: magnifyingGlass,
  axes: move,
  source: openFolder,
  pause: pauseButton,
  person,
  play: playButton,
  naming: priceTag,
  compare: scales,
  version: stack,
  warning,
  wireframe: wireframeGlobe,
}

export type GameIconName = keyof typeof ICONS

/**
 * An icon from game-icons.net (CC BY 3.0; credits in ./icons/CREDITS.md and Settings > Credits).
 * Shown with <img>, never inlined, and decorative: its meaning is always also in words, as visible
 * text or as the accessible name of the control it sits in.
 */
export function GameIcon({ name, size = 20 }: { name: GameIconName; size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small bundled static icon
    <img src={ICONS[name].src} alt="" aria-hidden="true" width={size} height={size} decoding="async" fetchPriority="low" data-icon={name} className="gg-icon" style={{ width: size, height: size, flex: `0 0 ${size}px` }} />
  )
}
