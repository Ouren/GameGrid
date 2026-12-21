/**
 * Viewport preferences for the 3D viewer (docs: .claude/plans/v1-ux-backlog.md B3, B3a). This is the
 * `viewport` part of the user preferences; `src/prefs/constants.ts` embeds `defaultViewport()` and
 * `parseViewport()`. Pure data only (zero Zod, no three.js), so startup shells, server, client, and
 * tests can all import it without pulling Zod into initial bundles.
 * Every field falls back to its default when missing or invalid, so a bad stored value never breaks the viewer.
 */

export const LIGHTING_PRESETS = ['neutral', 'studio-softbox', 'outdoor', 'rim', 'dark-turntable'] as const
export type LightingPresetId = (typeof LIGHTING_PRESETS)[number]

export const LIGHTING_SOURCES = ['hdri', 'studio'] as const
export type LightingSource = (typeof LIGHTING_SOURCES)[number]

export const VIEW_MODES = [
  'shaded',
  'wireframe',
  'normals',
  'uv',
  'albedo',
  'roughness',
  'metalness',
  'ao',
  'texel-density',
] as const
export type ViewMode = (typeof VIEW_MODES)[number]

export const VIEW_MODE_LABELS: Readonly<Record<ViewMode, string>> = {
  shaded: 'Shaded',
  wireframe: 'Wireframe',
  normals: 'Normals',
  uv: 'UV checker',
  albedo: 'Unlit albedo',
  roughness: 'Roughness',
  metalness: 'Metalness',
  ao: 'Ambient occlusion',
  'texel-density': 'Texel density',
}

export const TONE_MAPPINGS = ['none', 'linear', 'reinhard', 'cineon', 'aces', 'agx', 'neutral'] as const
export type ToneMappingName = (typeof TONE_MAPPINGS)[number]

export const SHADOW_MODES = ['none', 'contact', 'soft'] as const
export type ShadowMode = (typeof SHADOW_MODES)[number]

export const BACKGROUND_MODES = ['solid', 'gradient'] as const
export type BackgroundMode = (typeof BACKGROUND_MODES)[number]

export interface ViewportBackgroundPrefs {
  mode: BackgroundMode
  color: string
  /** Bottom colour of the gradient. */
  color2: string
}

export interface ViewportLightingPrefs {
  preset: LightingPresetId
  /** Environment lighting source: bundled CC0 HDRI map or procedural studio Lightformers. */
  source: LightingSource
  /** Environment rotation about the vertical axis, degrees. */
  rotationDeg: number
  /** Multiplier on environment (sky) intensity, leaving the directional key light unchanged. */
  envIntensity: number
  /** Blur applied when drawing the environment as the viewport background. */
  backgroundBlur: number
  shadows: ShadowMode
  ground: boolean
  /** Draw the environment itself behind the model instead of the background colour. */
  showEnvironment: boolean
}

/** The fly camera of the .map preview (docs/engines/quake.md §4.4), apart from the model viewer's own camera. */
export interface ViewportFlyPrefs {
  /** Times the base speed of 320 map units a second. */
  speed: number
  /** Mouse look. */
  sensitivity: number
  invertY: boolean
  /** Vertical, degrees. */
  fov: number
}

export interface ViewportPrefs {
  orbitSpeed: number
  panSpeed: number
  zoomSpeed: number
  invertOrbit: boolean
  invertPan: boolean
  invertZoom: boolean
  grid: boolean
  axes: boolean
  background: ViewportBackgroundPrefs
  viewMode: ViewMode
  fov: number
  toneMapping: ToneMappingName
  exposure: number
  lighting: ViewportLightingPrefs
  fly: ViewportFlyPrefs
}

export function defaultViewport(): ViewportPrefs {
  return {
    orbitSpeed: 1,
    panSpeed: 1,
    zoomSpeed: 1,
    invertOrbit: false,
    invertPan: false,
    invertZoom: false,
    grid: true,
    axes: false,
    background: { mode: 'gradient', color: '#2b2f36', color2: '#14161a' },
    viewMode: 'shaded',
    fov: 45,
    toneMapping: 'neutral',
    exposure: 1,
    lighting: { preset: 'neutral', source: 'hdri', rotationDeg: 0, envIntensity: 1, backgroundBlur: 0.15, shadows: 'contact', ground: true, showEnvironment: false },
    fly: { speed: 1, sensitivity: 1, invertY: false, fov: 70 },
  }
}

/**
 * The controls in the 3D viewer's Lighting and Camera and tone panel, and nothing else: not the view
 * mode, grid, axes, background or speeds. Their defaults come from `defaultViewport()`, so there is one
 * list of values, shared with Settings > 3D viewport.
 */
export function panelControls(p: ViewportPrefs): Pick<ViewportPrefs, 'lighting' | 'exposure' | 'fov' | 'toneMapping'> {
  return { lighting: { ...p.lighting }, exposure: p.exposure, fov: p.fov, toneMapping: p.toneMapping }
}

/** `prefs` with the panel's controls back at their defaults and everything else as it was. */
export function resetPanelControls(prefs: ViewportPrefs): ViewportPrefs {
  return { ...prefs, ...panelControls(defaultViewport()) }
}

/** True when every control in the panel is already at its default. */
export function panelIsDefault(prefs: ViewportPrefs): boolean {
  const a = panelControls(prefs)
  const d = panelControls(defaultViewport())
  return a.exposure === d.exposure && a.fov === d.fov && a.toneMapping === d.toneMapping && (Object.keys(d.lighting) as (keyof ViewportPrefs['lighting'])[]).every((k) => a.lighting[k] === d.lighting[k])
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/
const asObj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const boolField = (raw: unknown, fallback: boolean): boolean => (typeof raw === 'boolean' ? raw : fallback)
const numField = (raw: unknown, min: number, max: number, fallback: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max ? raw : fallback
const hexField = (raw: unknown, fallback: string): string => (typeof raw === 'string' && HEX_RE.test(raw) ? raw : fallback)
const enumField = <T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T =>
  typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback

/** Parses stored preferences field by field: unknown, missing or invalid values take their defaults. Never throws. */
export function parseViewport(raw: unknown): ViewportPrefs {
  const d = defaultViewport()
  const r = asObj(raw)
  const bg = asObj(r.background)
  const li = asObj(r.lighting)
  const fl = asObj(r.fly)
  return {
    orbitSpeed: numField(r.orbitSpeed, 0.1, 5, d.orbitSpeed),
    panSpeed: numField(r.panSpeed, 0.1, 5, d.panSpeed),
    zoomSpeed: numField(r.zoomSpeed, 0.1, 5, d.zoomSpeed),
    invertOrbit: boolField(r.invertOrbit, d.invertOrbit),
    invertPan: boolField(r.invertPan, d.invertPan),
    invertZoom: boolField(r.invertZoom, d.invertZoom),
    grid: boolField(r.grid, d.grid),
    axes: boolField(r.axes, d.axes),
    background: {
      mode: enumField(bg.mode, BACKGROUND_MODES, d.background.mode),
      color: hexField(bg.color, d.background.color),
      color2: hexField(bg.color2, d.background.color2),
    },
    viewMode: enumField(r.viewMode, VIEW_MODES, d.viewMode),
    fov: numField(r.fov, 15, 100, d.fov),
    toneMapping: enumField(r.toneMapping, TONE_MAPPINGS, d.toneMapping),
    exposure: numField(r.exposure, 0.1, 4, d.exposure),
    lighting: {
      preset: enumField(li.preset, LIGHTING_PRESETS, d.lighting.preset),
      source: enumField(li.source, LIGHTING_SOURCES, d.lighting.source),
      rotationDeg: numField(li.rotationDeg, 0, 360, d.lighting.rotationDeg),
      envIntensity: numField(li.envIntensity, 0.1, 3, d.lighting.envIntensity),
      backgroundBlur: numField(li.backgroundBlur, 0, 1, d.lighting.backgroundBlur),
      shadows: enumField(li.shadows, SHADOW_MODES, d.lighting.shadows),
      ground: boolField(li.ground, d.lighting.ground),
      showEnvironment: boolField(li.showEnvironment, d.lighting.showEnvironment),
    },
    fly: {
      speed: numField(fl.speed, 0.25, 4, d.fly.speed),
      sensitivity: numField(fl.sensitivity, 0.1, 5, d.fly.sensitivity),
      invertY: boolField(fl.invertY, d.fly.invertY),
      fov: numField(fl.fov, 50, 100, d.fly.fov),
    },
  }
}

export const PRESET_LABELS: Record<LightingPresetId, string> = {
  neutral: 'Neutral',
  'studio-softbox': 'Studio softbox',
  outdoor: 'Outdoor sun and sky',
  rim: 'Rim / back light',
  'dark-turntable': 'Dark turntable',
}
