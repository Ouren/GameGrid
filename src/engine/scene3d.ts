/**
 * Engine-neutral 3D scene & material intermediate representation (IR) shared by engine preview
 * builders (`src/preview/*`) and the Three.js viewers (`src/components/preview/scene3d/*`).
 * Pure types and numeric caps: zero runtime imports, zero engine-parser dependencies.
 */

export type ScenePreviewEngine = 'godot' | 'unity' | 'pbr-set' | 'mtl' | 'usd' | 'blender'

export const MAX_SCENE_NODES = 256
export const MAX_SCENE_MATERIALS = 32
export const MAX_SCENE_NESTING_DEPTH = 4
export const MAX_SCENE_TOTAL_NODES = 512
export const MAX_SCENE_TOTAL_SUBSCENES = 32
export const SCENE_MODEL_MAX_BYTES = 128 * 1024 * 1024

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

export type AlphaMode = 'disabled' | 'alpha' | 'alpha-scissor' | 'alpha-hash' | 'alpha-depth-pre-pass'
export type CullMode = 'back' | 'front' | 'disabled'
export type ShadingMode = 'unshaded' | 'per-pixel' | 'per-vertex'
export type BlendMode = 'mix' | 'add' | 'sub' | 'mul' | 'premult-alpha'
export type TextureFilter =
  | 'nearest'
  | 'linear'
  | 'nearest-mipmap'
  | 'linear-mipmap'
  | 'nearest-mipmap-aniso'
  | 'linear-mipmap-aniso'

export interface PbrMaterialData {
  materialType: 'StandardMaterial3D' | 'ORMMaterial3D'
  previewSupport: 'full' | 'partial'
  albedoColor: [number, number, number, number]
  /** True when an albedo texture slot is declared by the source material (enables missing-texture fallback). */
  hasAlbedoTexture?: boolean
  metallic: number
  metallicSpecular: number
  metallicTextureChannel: number
  roughness: number
  roughnessTextureChannel: number
  normalEnabled: boolean
  normalScale: number
  /** Tangent-space normal convention (`gl` OpenGL +Y, `dx` DirectX -Y). Defaults to `'gl'`. */
  normalFormat?: 'gl' | 'dx'
  heightEnabled?: boolean
  heightScale?: number
  opacityMapEnabled?: boolean
  emissionEnabled: boolean
  emissionColor: [number, number, number]
  emissionEnergy: number
  emissionOperator: 'add' | 'multiply'
  aoEnabled: boolean
  aoLightAffect: number
  aoTextureChannel: number
  clearcoatEnabled: boolean
  clearcoat: number
  clearcoatRoughness: number
  rimEnabled: boolean
  rim: number
  rimTint: number
  transmissionEnabled?: boolean
  transmission?: number
  ior?: number
  thickness?: number
  sheenEnabled?: boolean
  sheen?: number
  sheenRoughness?: number
  sheenColor?: [number, number, number]
  anisotropyEnabled?: boolean
  anisotropy?: number
  anisotropyRotation?: number
  detailEnabled?: boolean
  detailBlendMode?: 'mix' | 'add' | 'sub' | 'mul'
  detailUvScale?: [number, number]
  detailUvOffset?: [number, number]
  detailNormalScale?: number
  transparency: AlphaMode
  alphaScissorThreshold: number
  cullMode: CullMode
  shadingMode: ShadingMode
  blendMode: BlendMode
  uv1Scale: [number, number, number]
  uv1Offset: [number, number, number]
  uv1Triplanar: boolean
  textureFilter: TextureFilter
  vertexColorUseAsAlbedo: boolean
  nextPassExtId?: string
  unsupportedFeatures: string[]
}

/**
 * Canonical engine-neutral PBR material defaults shared across Godot, Unity, PBR texture sets,
 * Wavefront `.mtl`, OpenUSD, and Blender Material Preview builders.
 */
export function createDefaultPbrMaterial(overrides: Partial<PbrMaterialData> = {}): PbrMaterialData {
  return {
    materialType: 'StandardMaterial3D',
    previewSupport: 'full',
    albedoColor: [1, 1, 1, 1],
    metallic: 0,
    metallicSpecular: 0.5,
    metallicTextureChannel: 2,
    roughness: 0.75,
    roughnessTextureChannel: 1,
    normalEnabled: false,
    normalScale: 1,
    normalFormat: 'gl',
    emissionEnabled: false,
    emissionColor: [0, 0, 0],
    emissionEnergy: 1,
    emissionOperator: 'add',
    aoEnabled: false,
    aoLightAffect: 0,
    aoTextureChannel: 0,
    clearcoatEnabled: false,
    clearcoat: 0,
    clearcoatRoughness: 0.5,
    rimEnabled: false,
    rim: 0,
    rimTint: 0.5,
    transparency: 'disabled',
    alphaScissorThreshold: 0.5,
    cullMode: 'back',
    shadingMode: 'per-pixel',
    blendMode: 'mix',
    uv1Scale: [1, 1, 1],
    uv1Offset: [0, 0, 0],
    uv1Triplanar: false,
    textureFilter: 'linear-mipmap-aniso',
    vertexColorUseAsAlbedo: false,
    unsupportedFeatures: [],
    ...overrides,
  }
}

export interface CanvasMaterialData {
  materialType: 'CanvasItemMaterial'
  previewSupport: 'full'
  blendMode: BlendMode
  lightMode: 'normal' | 'unshaded' | 'light-only'
  particlesAnimation: boolean
  particlesAnimHFrames: number
  particlesAnimVFrames: number
  particlesAnimLoop: boolean
}

export interface SkyMaterialData {
  materialType: 'ProceduralSkyMaterial' | 'PanoramaSkyMaterial' | 'PhysicalSkyMaterial'
  previewSupport: 'full' | 'partial'
  skyTopColor: [number, number, number]
  skyHorizonColor: [number, number, number]
  skyCurve: number
  groundBottomColor: [number, number, number]
  groundHorizonColor: [number, number, number]
  groundCurve: number
  energyMultiplier: number
}

export type MaterialPreviewData = PbrMaterialData | CanvasMaterialData | SkyMaterialData

export interface SceneNodeTransform {
  /** Row-major 3x4 basis + origin (for Godot `Transform3D` or precomposed matrices). */
  matrix?: [number, number, number, number, number, number, number, number, number, number, number, number]
  position?: [number, number, number]
  /** Euler XYZ angles in radians (`YXZ` rotation order). */
  rotation?: [number, number, number]
  quaternion?: [number, number, number, number]
  scale?: [number, number, number]
}

export type ScenePrimitiveMesh =
  | { kind: 'box'; size: [number, number, number] }
  | { kind: 'sphere'; radius: number; height: number }
  | { kind: 'plane'; size: [number, number] }
  | { kind: 'quad'; size: [number, number] }
  | { kind: 'cylinder'; topRadius: number; bottomRadius: number; height: number }
  | { kind: 'capsule'; radius: number; height: number }
  | { kind: 'torus'; innerRadius: number; outerRadius: number }
  | { kind: 'prism'; size: [number, number, number] }
  | { kind: 'polygon'; points: [number, number][]; depth: number }

export interface SceneSprite3d {
  textureUrl?: string
  region?: { x: number; y: number; w: number; h: number }
  hframes?: number
  vframes?: number
  frame?: number
  pixelSize: number
  centered: boolean
  offset?: [number, number]
  flipH?: boolean
  flipV?: boolean
  modulate?: [number, number, number, number]
  billboard?: 'disabled' | 'enabled' | 'fixed-y'
}

export interface SceneLabel3d {
  text: string
  pixelSize: number
  fontSize: number
  modulate?: [number, number, number, number]
  billboard?: 'disabled' | 'enabled' | 'fixed-y'
}

export interface SceneEnvironment {
  backgroundColor?: [number, number, number]
  ambientColor?: [number, number, number]
  ambientEnergy?: number
  skyTopColor?: [number, number, number]
  skyHorizonColor?: [number, number, number]
}

export interface SceneLight {
  kind: 'directional' | 'omni' | 'spot'
  color: [number, number, number]
  energy: number
  range?: number
  spotAngle?: number
  shadow?: boolean
}
