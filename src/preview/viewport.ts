/**
 * Viewport preferences for the 3D viewer (docs: .claude/plans/v1-ux-backlog.md B3, B3a). This is the
 * `viewport` part of the user preferences; UX/UI's `src/prefs/schema.ts` embeds `viewportSchema`.
 * Pure data and Zod only (no three.js), so server, client and tests can all import it.
 * Every field falls back to its default when missing or invalid, so a bad stored value never breaks the viewer.
 */
import { z } from 'zod'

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

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const speed = z.number().min(0.1).max(5)

const backgroundSchema = z.object({
  mode: z.enum(['solid', 'gradient']),
  color: hex,
  /** Bottom colour of the gradient. */
  color2: hex,
})

const lightingSchema = z.object({
  preset: z.enum(LIGHTING_PRESETS),
  /** Environment lighting source: bundled CC0 HDRI map or procedural studio Lightformers. */
  source: z.enum(LIGHTING_SOURCES).catch('hdri'),
  /** Environment rotation about the vertical axis, degrees. */
  rotationDeg: z.number().min(0).max(360),
  /** Multiplier on environment (sky) intensity, leaving the directional key light unchanged. */
  envIntensity: z.number().min(0.1).max(3).catch(1),
  /** Blur applied when drawing the environment as the viewport background. */
  backgroundBlur: z.number().min(0).max(1).catch(0.15),
  shadows: z.enum(SHADOW_MODES),
  ground: z.boolean(),
  /** Draw the environment itself behind the model instead of the background colour. */
  showEnvironment: z.boolean(),
})

/** The fly camera of the .map preview (docs/engines/quake.md §4.4), apart from the model viewer's own camera. */
const flySchema = z.object({
  /** Times the base speed of 320 map units a second. */
  speed: z.number().min(0.25).max(4),
  /** Mouse look. */
  sensitivity: z.number().min(0.1).max(5),
  invertY: z.boolean(),
  /** Vertical, degrees. */
  fov: z.number().min(50).max(100),
})

export const viewportSchema = z.object({
  orbitSpeed: speed,
  panSpeed: speed,
  zoomSpeed: speed,
  invertOrbit: z.boolean(),
  invertPan: z.boolean(),
  invertZoom: z.boolean(),
  grid: z.boolean(),
  axes: z.boolean(),
  background: backgroundSchema,
  viewMode: z.enum(VIEW_MODES),
  fov: z.number().min(15).max(100),
  toneMapping: z.enum(TONE_MAPPINGS),
  exposure: z.number().min(0.1).max(4),
  lighting: lightingSchema,
  fly: flySchema,
})

export type ViewportPrefs = z.infer<typeof viewportSchema>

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

const asObj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Keeps `raw[key]` when it passes `schema`, else the default. */
function field<T>(schema: z.ZodType<T>, raw: unknown, fallback: T): T {
  const r = schema.safeParse(raw)
  return r.success ? r.data : fallback
}

/** Parses stored preferences field by field: unknown, missing or invalid values take their defaults. Never throws. */
export function parseViewport(raw: unknown): ViewportPrefs {
  const d = defaultViewport()
  const r = asObj(raw)
  const bg = asObj(r.background)
  const li = asObj(r.lighting)
  const fl = asObj(r.fly)
  return {
    orbitSpeed: field(speed, r.orbitSpeed, d.orbitSpeed),
    panSpeed: field(speed, r.panSpeed, d.panSpeed),
    zoomSpeed: field(speed, r.zoomSpeed, d.zoomSpeed),
    invertOrbit: field(z.boolean(), r.invertOrbit, d.invertOrbit),
    invertPan: field(z.boolean(), r.invertPan, d.invertPan),
    invertZoom: field(z.boolean(), r.invertZoom, d.invertZoom),
    grid: field(z.boolean(), r.grid, d.grid),
    axes: field(z.boolean(), r.axes, d.axes),
    background: {
      mode: field(backgroundSchema.shape.mode, bg.mode, d.background.mode),
      color: field(hex, bg.color, d.background.color),
      color2: field(hex, bg.color2, d.background.color2),
    },
    viewMode: field(viewportSchema.shape.viewMode, r.viewMode, d.viewMode),
    fov: field(viewportSchema.shape.fov, r.fov, d.fov),
    toneMapping: field(viewportSchema.shape.toneMapping, r.toneMapping, d.toneMapping),
    exposure: field(viewportSchema.shape.exposure, r.exposure, d.exposure),
    lighting: {
      preset: field(lightingSchema.shape.preset, li.preset, d.lighting.preset),
      source: field(lightingSchema.shape.source, li.source, d.lighting.source),
      rotationDeg: field(lightingSchema.shape.rotationDeg, li.rotationDeg, d.lighting.rotationDeg),
      envIntensity: field(lightingSchema.shape.envIntensity, li.envIntensity, d.lighting.envIntensity),
      backgroundBlur: field(lightingSchema.shape.backgroundBlur, li.backgroundBlur, d.lighting.backgroundBlur),
      shadows: field(lightingSchema.shape.shadows, li.shadows, d.lighting.shadows),
      ground: field(z.boolean(), li.ground, d.lighting.ground),
      showEnvironment: field(z.boolean(), li.showEnvironment, d.lighting.showEnvironment),
    },
    fly: {
      speed: field(flySchema.shape.speed, fl.speed, d.fly.speed),
      sensitivity: field(flySchema.shape.sensitivity, fl.sensitivity, d.fly.sensitivity),
      invertY: field(z.boolean(), fl.invertY, d.fly.invertY),
      fov: field(flySchema.shape.fov, fl.fov, d.fly.fov),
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
