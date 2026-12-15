/**
 * Clean-room Godot 4 material data extractor (StandardMaterial3D, ORMMaterial3D, CanvasItemMaterial,
 * ProceduralSkyMaterial, PanoramaSkyMaterial, PhysicalSkyMaterial, ShaderMaterial, VisualShader,
 * FogMaterial, ParticleProcessMaterial).
 * Pure: consumes a parsed GodotDoc and returns plain JSON-safe structured data. Never touches fs.
 */
import { capText } from '../limits'
import type { GodotDoc, GodotExtResource, GodotSubResource, GodotValue } from './parse'

export type MaterialTexRef =
  | { kind: 'ext'; id: string; path: string; uid?: string }
  | { kind: 'procedural'; texture: ProceduralTextureDef }

export type ProceduralTextureDef =
  | {
      kind: 'gradient1d'
      width: number
      offsets: number[]
      /** Flat RGBA tuples (4 numbers per stop). */
      colors: number[]
    }
  | {
      kind: 'gradient2d'
      width: number
      height: number
      fill: 'linear' | 'radial' | 'square'
      fillFrom: [number, number]
      fillTo: [number, number]
      offsets: number[]
      colors: number[]
    }
  | {
      kind: 'noise2d'
      width: number
      height: number
      seed: number
      frequency: number
      fractalOctaves: number
      seamless: boolean
      asNormalMap: boolean
      bumpStrength: number
      offsets?: number[]
      colors?: number[]
    }

export type GodotTransparency = 'disabled' | 'alpha' | 'alpha-scissor' | 'alpha-hash' | 'alpha-depth-pre-pass'
export type GodotCullMode = 'back' | 'front' | 'disabled'
export type GodotShadingMode = 'unshaded' | 'per-pixel' | 'per-vertex'
export type GodotBlendMode = 'mix' | 'add' | 'sub' | 'mul' | 'premult-alpha'
export type GodotTextureFilter = 'nearest' | 'linear' | 'nearest-mipmap' | 'linear-mipmap' | 'nearest-mipmap-aniso' | 'linear-mipmap-aniso'

export interface GodotPbrMaterialData {
  materialType: 'StandardMaterial3D' | 'ORMMaterial3D'
  previewSupport: 'full' | 'partial'
  albedoColor: [number, number, number, number]
  albedoTexture?: MaterialTexRef
  metallic: number
  metallicSpecular: number
  metallicTexture?: MaterialTexRef
  metallicTextureChannel: number
  roughness: number
  roughnessTexture?: MaterialTexRef
  roughnessTextureChannel: number
  ormTexture?: MaterialTexRef
  normalEnabled: boolean
  normalScale: number
  normalTexture?: MaterialTexRef
  emissionEnabled: boolean
  emissionColor: [number, number, number]
  emissionEnergy: number
  emissionOperator: 'add' | 'multiply'
  emissionTexture?: MaterialTexRef
  aoEnabled: boolean
  aoLightAffect: number
  aoTexture?: MaterialTexRef
  aoTextureChannel: number
  clearcoatEnabled: boolean
  clearcoat: number
  clearcoatRoughness: number
  clearcoatTexture?: MaterialTexRef
  rimEnabled: boolean
  rim: number
  rimTint: number
  transparency: GodotTransparency
  alphaScissorThreshold: number
  cullMode: GodotCullMode
  shadingMode: GodotShadingMode
  blendMode: GodotBlendMode
  uv1Scale: [number, number, number]
  uv1Offset: [number, number, number]
  uv1Triplanar: boolean
  textureFilter: GodotTextureFilter
  vertexColorUseAsAlbedo: boolean
  nextPassExtId?: string
  unsupportedFeatures: string[]
}

export interface GodotCanvasMaterialData {
  materialType: 'CanvasItemMaterial'
  previewSupport: 'full'
  blendMode: GodotBlendMode
  lightMode: 'normal' | 'unshaded' | 'light-only'
  particlesAnimation: boolean
  particlesAnimHFrames: number
  particlesAnimVFrames: number
  particlesAnimLoop: boolean
}

export interface GodotSkyMaterialData {
  materialType: 'ProceduralSkyMaterial' | 'PanoramaSkyMaterial' | 'PhysicalSkyMaterial'
  previewSupport: 'full' | 'partial'
  skyTopColor: [number, number, number]
  skyHorizonColor: [number, number, number]
  skyCurve: number
  groundBottomColor: [number, number, number]
  groundHorizonColor: [number, number, number]
  groundCurve: number
  energyMultiplier: number
  panoramaTexture?: MaterialTexRef
}

export interface GodotShaderParam {
  name: string
  kind: 'bool' | 'number' | 'vec2' | 'vec3' | 'vec4' | 'color' | 'texture' | 'procedural-texture'
  value?: boolean | number | number[]
  tex?: MaterialTexRef
}

export interface GodotShaderMaterialData {
  materialType: 'ShaderMaterial'
  previewSupport: 'shader' | 'unsupported'
  shaderExt?: { id: string; path: string; uid?: string }
  shaderSubId?: string
  hasEmbeddedShader?: boolean
  embeddedShaderType?: string
  renderPriority?: number
  nextPassExtId?: string
  params: GodotShaderParam[]
  unsupportedReason?: string
}

export interface GodotUnsupportedMaterialData {
  materialType: 'VisualShader' | 'FogMaterial' | 'ParticleProcessMaterial'
  previewSupport: 'unsupported'
  reason: string
}

export type GodotMaterialData =
  | GodotPbrMaterialData
  | GodotCanvasMaterialData
  | GodotSkyMaterialData
  | GodotShaderMaterialData
  | GodotUnsupportedMaterialData

const MAX_SHADER_PARAMS = 256
const MAX_GRADIENT_STOPS = 16

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: GodotValue | undefined, fallback: number, min = -1e6, max = 1e6): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
const int = (v: GodotValue | undefined, fallback: number, min = 0, max = 100): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.trunc(v))) : fallback
const bool = (v: GodotValue | undefined, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

function ctorArgs(v: GodotValue | undefined, expected: string): number[] | null {
  if (!isObj(v)) return null
  const r = v as Record<string, unknown>
  if (r.ctor !== expected || !Array.isArray(r.args)) return null
  return r.args.every((n): n is number => typeof n === 'number' && Number.isFinite(n)) ? r.args : null
}

function color4(v: GodotValue | undefined, fallback: [number, number, number, number]): [number, number, number, number] {
  const a = ctorArgs(v, 'Color')
  if (!a || a.length < 3) return fallback
  return [a[0]!, a[1]!, a[2]!, a.length >= 4 ? a[3]! : 1]
}

function color3(v: GodotValue | undefined, fallback: [number, number, number]): [number, number, number] {
  const a = ctorArgs(v, 'Color')
  if (!a || a.length < 3) return fallback
  return [a[0]!, a[1]!, a[2]!]
}

function vec2(v: GodotValue | undefined, fallback: [number, number]): [number, number] {
  const a = ctorArgs(v, 'Vector2') ?? ctorArgs(v, 'Vector2i')
  return a && a.length >= 2 ? [a[0]!, a[1]!] : fallback
}

function vec3(v: GodotValue | undefined, fallback: [number, number, number]): [number, number, number] {
  const a = ctorArgs(v, 'Vector3') ?? ctorArgs(v, 'Vector3i')
  return a && a.length >= 3 ? [a[0]!, a[1]!, a[2]!] : fallback
}

function refOf(v: GodotValue | undefined): { ref: 'ext' | 'sub'; id: string } | null {
  if (!isObj(v)) return null
  const r = v as Record<string, unknown>
  if ((r.ref !== 'ext' && r.ref !== 'sub') || typeof r.id !== 'string') return null
  return { ref: r.ref, id: r.id }
}

function extractGradient(sub: GodotSubResource | undefined): { offsets: number[]; colors: number[] } {
  const props = sub?.props
  const rawOffsets = ctorArgs(props?.offsets, 'PackedFloat32Array') ?? []
  const rawColors = ctorArgs(props?.colors, 'PackedColorArray') ?? []
  if (!rawOffsets.length || rawColors.length < 4) {
    return { offsets: [0, 1], colors: [0, 0, 0, 1, 1, 1, 1, 1] }
  }
  const stops = Math.min(MAX_GRADIENT_STOPS, rawOffsets.length, Math.floor(rawColors.length / 4))
  return {
    offsets: rawOffsets.slice(0, stops),
    colors: rawColors.slice(0, stops * 4),
  }
}

function extractProceduralTex(sub: GodotSubResource | undefined, subById: Map<string, GodotSubResource>): ProceduralTextureDef | null {
  if (!sub || !sub.props) return null
  const p = sub.props
  if (sub.type === 'GradientTexture1D') {
    const gradRef = refOf(p.gradient)
    const grad = gradRef?.ref === 'sub' ? extractGradient(subById.get(gradRef.id)) : { offsets: [0, 1], colors: [0, 0, 0, 1, 1, 1, 1, 1] }
    return { kind: 'gradient1d', width: int(p.width, 256, 4, 1024), ...grad }
  }
  if (sub.type === 'GradientTexture2D') {
    const gradRef = refOf(p.gradient)
    const grad = gradRef?.ref === 'sub' ? extractGradient(subById.get(gradRef.id)) : { offsets: [0, 1], colors: [0, 0, 0, 1, 1, 1, 1, 1] }
    const fillMap: Record<number, 'linear' | 'radial' | 'square'> = { 0: 'linear', 1: 'radial', 2: 'square' }
    return {
      kind: 'gradient2d',
      width: int(p.width, 128, 4, 512),
      height: int(p.height, 128, 4, 512),
      fill: fillMap[int(p.fill, 0, 0, 2)] ?? 'linear',
      fillFrom: vec2(p.fill_from, [0, 0]),
      fillTo: vec2(p.fill_to, [1, 0]),
      ...grad,
    }
  }
  if (sub.type === 'NoiseTexture2D') {
    const noiseRef = refOf(p.noise)
    const noiseSub = noiseRef?.ref === 'sub' ? subById.get(noiseRef.id) : undefined
    const np = noiseSub?.props
    const rampRef = refOf(p.color_ramp)
    const ramp = rampRef?.ref === 'sub' ? extractGradient(subById.get(rampRef.id)) : undefined
    return {
      kind: 'noise2d',
      width: int(p.width, 256, 8, 512),
      height: int(p.height, 256, 8, 512),
      seed: int(np?.seed, 0, -1_000_000, 1_000_000),
      frequency: num(np?.frequency, 0.01, 0.0001, 10),
      fractalOctaves: int(np?.fractal_octaves, 4, 1, 8),
      seamless: bool(p.seamless, false),
      asNormalMap: bool(p.as_normal_map, false),
      bumpStrength: num(p.bump_strength, 8, 0, 64),
      ...(ramp ? { offsets: ramp.offsets, colors: ramp.colors } : {}),
    }
  }
  return null
}

function resolveTexRef(
  v: GodotValue | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): MaterialTexRef | undefined {
  const r = refOf(v)
  if (!r) return undefined
  if (r.ref === 'ext') {
    const ext = extById.get(r.id)
    if (!ext) return undefined
    return { kind: 'ext', id: capText(ext.id), path: capText(ext.path), ...(ext.uid ? { uid: capText(ext.uid) } : {}) }
  }
  const proc = extractProceduralTex(subById.get(r.id), subById)
  return proc ? { kind: 'procedural', texture: proc } : undefined
}

const TRANSPARENCY: Record<number, GodotTransparency> = {
  0: 'disabled',
  1: 'alpha',
  2: 'alpha-scissor',
  3: 'alpha-hash',
  4: 'alpha-depth-pre-pass',
}
const CULL: Record<number, GodotCullMode> = { 0: 'back', 1: 'front', 2: 'disabled' }
const SHADING: Record<number, GodotShadingMode> = { 0: 'unshaded', 1: 'per-pixel', 2: 'per-vertex' }
const BLEND_3D: Record<number, GodotBlendMode> = { 0: 'mix', 1: 'add', 2: 'sub', 3: 'mul' }
const BLEND_2D: Record<number, GodotBlendMode> = { 0: 'mix', 1: 'add', 2: 'sub', 3: 'mul', 4: 'premult-alpha' }
const LIGHT_2D: Record<number, 'normal' | 'unshaded' | 'light-only'> = { 0: 'normal', 1: 'unshaded', 2: 'light-only' }
const FILTER: Record<number, GodotTextureFilter> = {
  0: 'nearest',
  1: 'linear',
  2: 'nearest-mipmap',
  3: 'linear-mipmap',
  4: 'nearest-mipmap-aniso',
  5: 'linear-mipmap-aniso',
}

const UNSUPPORTED_PBR_FLAGS: readonly [string, string][] = [
  ['uv1_triplanar', 'triplanar UV projection'],
  ['subsurf_scatter_enabled', 'subsurface scattering'],
  ['refraction_enabled', 'refraction'],
  ['heightmap_enabled', 'parallax heightmap'],
  ['detail_enabled', 'detail texture layer'],
  ['backlight_enabled', 'backlight transmission'],
  ['anisotropy_enabled', 'anisotropy'],
  ['grow', 'vertex grow'],
]

/** Extracts normalized PBR material data from a StandardMaterial3D or ORMMaterial3D property map. */
export function extractGodotPbrProps(
  rt: 'StandardMaterial3D' | 'ORMMaterial3D',
  props: Record<string, GodotValue>,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotPbrMaterialData {
  const unsupportedFeatures: string[] = []
  for (const [key, label] of UNSUPPORTED_PBR_FLAGS) {
    if (bool(props[key], false)) unsupportedFeatures.push(label)
  }
  const nextPass = refOf(props.next_pass)
  if (nextPass) unsupportedFeatures.push('chained next_pass material')

  const albedoTexture = resolveTexRef(props.albedo_texture, extById, subById)
  const metallicTexture = resolveTexRef(props.metallic_texture, extById, subById)
  const roughnessTexture = resolveTexRef(props.roughness_texture, extById, subById)
  const ormTexture = rt === 'ORMMaterial3D' ? resolveTexRef(props.orm_texture, extById, subById) : undefined
  const normalTexture = resolveTexRef(props.normal_texture, extById, subById)
  const emissionTexture = resolveTexRef(props.emission_texture, extById, subById)
  const aoTexture = resolveTexRef(props.ao_texture, extById, subById)
  const clearcoatTexture = resolveTexRef(props.clearcoat_texture, extById, subById)

  return {
    materialType: rt,
    previewSupport: unsupportedFeatures.length ? 'partial' : 'full',
    albedoColor: color4(props.albedo_color, [1, 1, 1, 1]),
    ...(albedoTexture ? { albedoTexture } : {}),
    metallic: num(props.metallic, rt === 'ORMMaterial3D' ? 1 : 0, 0, 1),
    metallicSpecular: num(props.metallic_specular, 0.5, 0, 1),
    ...(metallicTexture ? { metallicTexture } : {}),
    metallicTextureChannel: int(props.metallic_texture_channel, 0, 0, 4),
    roughness: num(props.roughness, 1, 0, 1),
    ...(roughnessTexture ? { roughnessTexture } : {}),
    roughnessTextureChannel: int(props.roughness_texture_channel, 0, 0, 4),
    ...(ormTexture ? { ormTexture } : {}),
    normalEnabled: bool(props.normal_enabled, false),
    normalScale: num(props.normal_scale, 1, -16, 16),
    ...(normalTexture ? { normalTexture } : {}),
    emissionEnabled: bool(props.emission_enabled, false),
    emissionColor: color3(props.emission, [0, 0, 0]),
    emissionEnergy: num(props.emission_energy_multiplier, 1, 0, 16),
    emissionOperator: int(props.emission_operator, 0, 0, 1) === 1 ? 'multiply' : 'add',
    ...(emissionTexture ? { emissionTexture } : {}),
    aoEnabled: bool(props.ao_enabled, rt === 'ORMMaterial3D' && Boolean(ormTexture)),
    aoLightAffect: num(props.ao_light_affect, 0, 0, 1),
    ...(aoTexture ? { aoTexture } : {}),
    aoTextureChannel: int(props.ao_texture_channel, 0, 0, 4),
    clearcoatEnabled: bool(props.clearcoat_enabled, false),
    clearcoat: num(props.clearcoat, 1, 0, 1),
    clearcoatRoughness: num(props.clearcoat_roughness, 0.5, 0, 1),
    ...(clearcoatTexture ? { clearcoatTexture } : {}),
    rimEnabled: bool(props.rim_enabled, false),
    rim: num(props.rim, 1, 0, 1),
    rimTint: num(props.rim_tint, 0.5, 0, 1),
    transparency: TRANSPARENCY[int(props.transparency, 0, 0, 4)] ?? 'disabled',
    alphaScissorThreshold: num(props.alpha_scissor_threshold, 0.5, 0, 1),
    cullMode: CULL[int(props.cull_mode, 0, 0, 2)] ?? 'back',
    shadingMode: SHADING[int(props.shading_mode, 1, 0, 2)] ?? 'per-pixel',
    blendMode: BLEND_3D[int(props.blend_mode, 0, 0, 3)] ?? 'mix',
    uv1Scale: vec3(props.uv1_scale, [1, 1, 1]),
    uv1Offset: vec3(props.uv1_offset, [0, 0, 0]),
    uv1Triplanar: bool(props.uv1_triplanar, false),
    textureFilter: FILTER[int(props.texture_filter, 3, 0, 5)] ?? 'linear-mipmap',
    vertexColorUseAsAlbedo: bool(props.vertex_color_use_as_albedo, false),
    ...(nextPass?.ref === 'ext' ? { nextPassExtId: capText(nextPass.id) } : {}),
    unsupportedFeatures,
  }
}

/** Extracts normalized ShaderMaterial data (referenced shader and `shader_parameter/*` overrides). */
export function extractGodotShaderProps(
  props: Record<string, GodotValue>,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotShaderMaterialData {
  const shaderRef = refOf(props.shader)
  let shaderExt: { id: string; path: string; uid?: string } | undefined
  let shaderSubId: string | undefined
  let hasEmbeddedShader = false
  let embeddedShaderType: string | undefined
  let unsupportedReason: string | undefined

  if (shaderRef?.ref === 'ext') {
    const ext = extById.get(shaderRef.id)
    if (ext) {
      shaderExt = { id: capText(ext.id), path: capText(ext.path), ...(ext.uid ? { uid: capText(ext.uid) } : {}) }
      if (ext.type === 'VisualShader') unsupportedReason = 'VisualShader graphs are not rendered in the browser.'
    }
  } else if (shaderRef?.ref === 'sub') {
    const sub = subById.get(shaderRef.id)
    shaderSubId = capText(shaderRef.id)
    if (sub?.type === 'VisualShader') {
      unsupportedReason = 'Embedded VisualShader graphs are not rendered in the browser.'
    } else if (sub?.type === 'Shader') {
      hasEmbeddedShader = true
      embeddedShaderType = 'Shader'
    }
  } else {
    unsupportedReason = 'ShaderMaterial has no shader assigned.'
  }

  const params: GodotShaderParam[] = []
  for (const [k, v] of Object.entries(props)) {
    if (!k.startsWith('shader_parameter/') || params.length >= MAX_SHADER_PARAMS) continue
    const name = capText(k.slice('shader_parameter/'.length))
    if (!name) continue
    if (typeof v === 'boolean') params.push({ name, kind: 'bool', value: v })
    else if (typeof v === 'number' && Number.isFinite(v)) params.push({ name, kind: 'number', value: v })
    else {
      const col = ctorArgs(v, 'Color')
      if (col && col.length >= 3) {
        params.push({ name, kind: 'color', value: [col[0]!, col[1]!, col[2]!, col[3] ?? 1] })
        continue
      }
      const v2 = ctorArgs(v, 'Vector2') ?? ctorArgs(v, 'Vector2i')
      if (v2 && v2.length >= 2) {
        params.push({ name, kind: 'vec2', value: v2.slice(0, 2) })
        continue
      }
      const v3 = ctorArgs(v, 'Vector3') ?? ctorArgs(v, 'Vector3i')
      if (v3 && v3.length >= 3) {
        params.push({ name, kind: 'vec3', value: v3.slice(0, 3) })
        continue
      }
      const v4 = ctorArgs(v, 'Vector4') ?? ctorArgs(v, 'Vector4i')
      if (v4 && v4.length >= 4) {
        params.push({ name, kind: 'vec4', value: v4.slice(0, 4) })
        continue
      }
      const tex = resolveTexRef(v, extById, subById)
      if (tex) {
        params.push({ name, kind: tex.kind === 'ext' ? 'texture' : 'procedural-texture', tex })
      }
    }
  }

  const nextPass = refOf(props.next_pass)
  return {
    materialType: 'ShaderMaterial',
    previewSupport: unsupportedReason ? 'unsupported' : 'shader',
    ...(shaderExt ? { shaderExt } : {}),
    ...(shaderSubId ? { shaderSubId } : {}),
    ...(hasEmbeddedShader ? { hasEmbeddedShader } : {}),
    ...(embeddedShaderType ? { embeddedShaderType } : {}),
    ...(typeof props.render_priority === 'number' && Number.isFinite(props.render_priority) ? { renderPriority: Math.trunc(props.render_priority) } : {}),
    ...(nextPass?.ref === 'ext' ? { nextPassExtId: capText(nextPass.id) } : {}),
    params,
    ...(unsupportedReason ? { unsupportedReason } : {}),
  }
}

const EXACT_ALBEDO_PARAM = /^(?:albedo|base_?color|diffuse|main|tex_?albedo|texture_?albedo|base)(?:_?(?:tex(?:ture)?|map))?$/i
const SUB_ALBEDO_PARAM = /albedo|diffuse|base_?color|main_?tex/i
const NON_ALBEDO_TEX_PARAM = /(?:normal|roughness|metallic|orm|ao|ambient|noise|offset|gradient|vertex_?anim|emission|emissive|depth|height|bump|flow|lut)/i
const ALBEDO_COLOR_PARAM = /^(?:albedo|albedo_?color|base_?color|diffuse|diffuse_?color|color|primary_?color|tint|modulate)$/i

/**
 * Approximates a `ShaderMaterial` as a `StandardMaterial3D` preview from its `shader_parameter/*`
 * textures and color/scalar parameters. Returns `null` for utility shaders with neither texture
 * nor albedo/primary color overrides so existing model textures stay intact.
 */
export function shaderMaterialToPbrPreview(mat: GodotShaderMaterialData): GodotPbrMaterialData | null {
  const params = Array.isArray(mat.params) ? mat.params : []
  const texParams = params.filter((p): p is GodotShaderParam & { tex: MaterialTexRef } => Boolean(p.tex))

  const pickTex = (re: RegExp) => texParams.find((p) => re.test(p.name))?.tex
  const albedoTexture =
    pickTex(EXACT_ALBEDO_PARAM) ??
    pickTex(SUB_ALBEDO_PARAM) ??
    texParams.find((p) => !NON_ALBEDO_TEX_PARAM.test(p.name))?.tex
  const normalTexture = pickTex(/normal/i)
  const ormTexture = pickTex(/^orm$|orm_?tex|orm_?map/i)
  const metallicTexture = pickTex(/metallic/i)
  const roughnessTexture = pickTex(/roughness/i)
  const emissionTexture = pickTex(/emission|emissive/i)
  const aoTexture = pickTex(/^(?:ao|ambient_?occlusion)(?:_?(?:tex(?:ture)?|map))?$/i)

  const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
  const colorParam = params.find(
    (p) => (p.kind === 'color' || p.kind === 'vec4' || p.kind === 'vec3') && ALBEDO_COLOR_PARAM.test(p.name) && Array.isArray(p.value) && p.value.length >= 3,
  )
  const rawColor = Array.isArray(colorParam?.value) ? colorParam.value : null
  const albedoColor: [number, number, number, number] = rawColor
    ? [clamp01(rawColor[0] ?? 1), clamp01(rawColor[1] ?? 1), clamp01(rawColor[2] ?? 1), clamp01(rawColor[3] ?? 1)]
    : [1, 1, 1, 1]

  const hasAnyTexture = Boolean(
    albedoTexture || normalTexture || ormTexture || metallicTexture || roughnessTexture || emissionTexture || aoTexture,
  )
  if (!hasAnyTexture && !colorParam) return null

  const numParam = (re: RegExp, fallback: number) => {
    const p = params.find((x) => x.kind === 'number' && typeof x.value === 'number' && re.test(x.name))
    return typeof p?.value === 'number' && Number.isFinite(p.value) ? clamp01(p.value) : fallback
  }

  return {
    materialType: 'StandardMaterial3D',
    previewSupport: 'partial',
    albedoColor,
    ...(albedoTexture ? { albedoTexture } : {}),
    metallic: numParam(/^metallic$/i, 0),
    metallicSpecular: 0.5,
    ...(metallicTexture ? { metallicTexture } : {}),
    metallicTextureChannel: 0,
    roughness: numParam(/^roughness$/i, 0.7),
    ...(roughnessTexture ? { roughnessTexture } : {}),
    roughnessTextureChannel: 0,
    ...(ormTexture ? { ormTexture } : {}),
    normalEnabled: Boolean(normalTexture),
    normalScale: 1,
    ...(normalTexture ? { normalTexture } : {}),
    emissionEnabled: Boolean(emissionTexture),
    emissionColor: [1, 1, 1],
    emissionEnergy: 1,
    emissionOperator: 'add',
    ...(emissionTexture ? { emissionTexture } : {}),
    aoEnabled: Boolean(aoTexture),
    aoLightAffect: 0,
    ...(aoTexture ? { aoTexture } : {}),
    aoTextureChannel: 0,
    clearcoatEnabled: false,
    clearcoat: 1,
    clearcoatRoughness: 0.5,
    rimEnabled: false,
    rim: 1,
    rimTint: 0.5,
    transparency: 'disabled',
    alphaScissorThreshold: 0.5,
    cullMode: 'back',
    shadingMode: 'per-pixel',
    blendMode: 'mix',
    uv1Scale: [1, 1, 1],
    uv1Offset: [0, 0, 0],
    uv1Triplanar: false,
    textureFilter: 'linear-mipmap',
    vertexColorUseAsAlbedo: false,
    unsupportedFeatures: ['shader-material-approximation'],
  }
}

/** Extracts normalized Sky material properties (shared by direct sky materials and `Sky` wrapper resources). */
function extractGodotSkyProps(
  rt: 'ProceduralSkyMaterial' | 'PanoramaSkyMaterial' | 'PhysicalSkyMaterial',
  props: Record<string, GodotValue>,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotSkyMaterialData {
  const panoramaTexture = rt === 'PanoramaSkyMaterial' ? resolveTexRef(props.panorama, extById, subById) : undefined
  return {
    materialType: rt,
    previewSupport: rt === 'PhysicalSkyMaterial' ? 'partial' : 'full',
    skyTopColor: color3(props.sky_top_color, [0.385, 0.454, 0.55]),
    skyHorizonColor: color3(props.sky_horizon_color, [0.646, 0.656, 0.67]),
    skyCurve: num(props.sky_curve, 0.15, 0.001, 4),
    groundBottomColor: color3(props.ground_bottom_color, [0.2, 0.169, 0.133]),
    groundHorizonColor: color3(props.ground_horizon_color, [0.646, 0.656, 0.67]),
    groundCurve: num(props.ground_curve, 0.02, 0.001, 4),
    energyMultiplier: num(props.energy_multiplier ?? props.sky_energy_multiplier, 1, 0, 8),
    ...(panoramaTexture ? { panoramaTexture } : {}),
  }
}

/** Extracts normalized material data from a parsed Godot resource document, or null if not a material. */
export function extractGodotMaterial(doc: GodotDoc): GodotMaterialData | null {
  if (doc.kind !== 'resource' || !doc.resourceType) return null
  const rt = doc.resourceType
  const props = doc.resourceProps ?? {}
  const extById = new Map<string, GodotExtResource>()
  for (const e of doc.extResources) if (!extById.has(e.id)) extById.set(e.id, e)
  const subById = new Map<string, GodotSubResource>()
  for (const s of doc.subResources) if (!subById.has(s.id)) subById.set(s.id, s)

  if (rt === 'StandardMaterial3D' || rt === 'ORMMaterial3D') {
    return extractGodotPbrProps(rt, props, extById, subById)
  }

  if (rt === 'CanvasItemMaterial') {
    return {
      materialType: 'CanvasItemMaterial',
      previewSupport: 'full',
      blendMode: BLEND_2D[int(props.blend_mode, 0, 0, 4)] ?? 'mix',
      lightMode: LIGHT_2D[int(props.light_mode, 0, 0, 2)] ?? 'normal',
      particlesAnimation: bool(props.particles_animation, false),
      particlesAnimHFrames: int(props.particles_anim_h_frames, 1, 1, 128),
      particlesAnimVFrames: int(props.particles_anim_v_frames, 1, 1, 128),
      particlesAnimLoop: bool(props.particles_anim_loop, false),
    }
  }

  if (rt === 'ProceduralSkyMaterial' || rt === 'PanoramaSkyMaterial' || rt === 'PhysicalSkyMaterial') {
    return extractGodotSkyProps(rt, props, extById, subById)
  }

  if (rt === 'Sky') {
    const skyRef = refOf(props.sky_material)
    if (skyRef?.ref === 'sub') {
      const sub = subById.get(skyRef.id)
      if (sub?.type === 'ProceduralSkyMaterial' || sub?.type === 'PanoramaSkyMaterial' || sub?.type === 'PhysicalSkyMaterial') {
        return extractGodotSkyProps(sub.type, sub.props ?? {}, extById, subById)
      }
    }
    return null
  }

  if (rt === 'ShaderMaterial') {
    return extractGodotShaderProps(props, extById, subById)
  }

  if (rt === 'VisualShader' || rt === 'FogMaterial' || rt === 'ParticleProcessMaterial') {
    const reasons: Record<typeof rt, string> = {
      VisualShader: 'Godot VisualShader node graphs are not evaluated in the browser.',
      FogMaterial: 'Volumetric FogMaterial requires Godot volumetric fog rendering.',
      ParticleProcessMaterial: 'ParticleProcessMaterial drives GPU particle simulation, not surface shading.',
    }
    return { materialType: rt, previewSupport: 'unsupported', reason: reasons[rt] }
  }

  return null
}

/** Lists all external texture refs inside a GodotMaterialData (for missing-texture tagging & preview resolution). */
export function materialExternalTextures(mat: GodotMaterialData): { slot: string; ref: Extract<MaterialTexRef, { kind: 'ext' }> }[] {
  const out: { slot: string; ref: Extract<MaterialTexRef, { kind: 'ext' }> }[] = []
  const add = (slot: string, ref: MaterialTexRef | undefined) => {
    if (ref?.kind === 'ext') out.push({ slot, ref })
  }
  if (mat.materialType === 'StandardMaterial3D' || mat.materialType === 'ORMMaterial3D') {
    add('albedo', mat.albedoTexture)
    add('orm', mat.ormTexture)
    add('metallic', mat.metallicTexture)
    add('roughness', mat.roughnessTexture)
    add('normal', mat.normalTexture)
    add('emission', mat.emissionTexture)
    add('ao', mat.aoTexture)
    add('clearcoat', mat.clearcoatTexture)
  } else if (mat.materialType === 'PanoramaSkyMaterial') {
    add('panorama', mat.panoramaTexture)
  } else if (mat.materialType === 'ShaderMaterial') {
    for (const p of mat.params) add(`shader_parameter/${p.name}`, p.tex)
  }
  return out
}
