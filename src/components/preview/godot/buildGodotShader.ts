/**
 * Builds a Three.js RawShaderMaterial (GLSL ES 3.00) and preview scene from a `GodotShaderSource`
 * (shared by ShaderViewer and PosterRenderer). Fetches shader + `#include` sources through app
 * routes, runs our clean-room transpiler, binds uniform defaults + `ShaderMaterial` overrides, and
 * tracks every GPU resource for leak-free disposal.
 */
import * as THREE from 'three'

import type { GodotShaderUniform } from '@/engine/godot/shaderParse'
import { SHADER_LIMITS } from '@/engine/godot/shaderParse'
import { transpileGodotShader, type TranspiledShader } from '@/engine/godot/shaderTranspile'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import type { GodotShaderSource } from '@/preview/types'
import type { ViewportPrefs } from '@/preview/viewport'

import { buildProceduralTexture, makeTestTexture, type BuiltinTestTexture } from '../scene3d/proceduralTextures'
import type { PreviewShape } from '../scene3d/buildMaterial'

export interface UniformValueMap {
  [name: string]: boolean | number | number[] | string
}

export interface BuiltGodotShader {
  scene: THREE.Group
  material: THREE.RawShaderMaterial
  transpiled: TranspiledShader
  radius: number
  isSky: boolean
  is2d: boolean
  /** Initial uniform values (defaults merged with ShaderMaterial overrides). */
  initialValues: UniformValueMap
  /** Updates a scalar/vector/color/bool uniform live in the shader. */
  setUniformValue: (u: GodotShaderUniform, val: boolean | number | number[]) => void
  /** Switches the built-in test texture for `TEXTURE` (canvas_item) or a sampler2D uniform. */
  setSamplerTestTexture: (uniformName: string, kind: BuiltinTestTexture) => void
  /** Updates lighting uniforms from GameGrid's active viewport preset. */
  applyLighting: (prefs: ViewportPrefs, camera: THREE.Camera) => void
  /** Updates `TIME` and viewport resolution uniforms. */
  setFrameState: (timeS: number, width: number, height: number) => void
  /** Switches 3D preview geometry (spatial shaders). */
  setShape: (shape: PreviewShape) => void
  /** Disposes all geometries, materials, and textures. */
  dispose: () => void
}

function makeShaderGeometry(shape: PreviewShape): THREE.BufferGeometry {
  let g: THREE.BufferGeometry
  switch (shape) {
    case 'cube':
      g = new THREE.BoxGeometry(1.5, 1.5, 1.5, 24, 24, 24)
      break
    case 'cylinder':
      g = new THREE.CylinderGeometry(0.85, 0.85, 1.65, 64, 24)
      break
    case 'plane':
      g = new THREE.PlaneGeometry(2.0, 2.0, 48, 48)
      break
    case 'torus-knot':
      g = new THREE.TorusKnotGeometry(0.62, 0.22, 160, 32)
      break
    default:
      g = new THREE.SphereGeometry(0.95, 64, 48)
      break
  }
  try {
    g.computeTangents()
  } catch {
    // Fallback tangent computed in vertex shader when unavailable.
  }
  return g
}

async function fetchTextCapped(url: string, maxBytes: number, signal: AbortSignal): Promise<string | null> {
  const res = await fetch(url, { signal })
  if (!res.ok) return null
  const buf = await res.arrayBuffer()
  if (buf.byteLength > maxBytes) return null
  return new TextDecoder('utf-8').decode(buf)
}

async function loadImageTex(url: string, srgb: boolean, hints: string[], signal: AbortSignal): Promise<THREE.Texture | null> {
  const res = await fetch(url, { signal })
  if (!res.ok) return null
  const blob = await res.blob()
  if (signal.aborted) return null
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob)
  } catch {
    return null
  }
  if (signal.aborted) {
    bmp.close()
    return null
  }
  const tex = new THREE.Texture(bmp)
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  const repeat = hints.includes('repeat_enable') || !hints.includes('repeat_disable')
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping
  const nearest = hints.some((h) => h.startsWith('filter_nearest'))
  tex.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter
  tex.minFilter = nearest ? THREE.NearestFilter : THREE.LinearMipmapLinearFilter
  if (nearest) tex.generateMipmaps = false
  tex.flipY = true
  tex.needsUpdate = true
  return tex
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function makeThreeUniformValue(u: GodotShaderUniform, raw: boolean | number | number[] | undefined, linearizeColor: boolean): unknown {
  const isColor = u.hints.includes('source_color') && linearizeColor
  const conv = (n: number) => (isColor ? srgbToLinear(Math.min(1, Math.max(0, n))) : n)
  if (u.type === 'bool') return Boolean(raw ?? false)
  if (u.type === 'int' || u.type === 'uint') return Math.trunc(typeof raw === 'number' ? raw : 0)
  if (u.type === 'float') return typeof raw === 'number' ? raw : 0
  if (u.type === 'vec2' || u.type === 'ivec2' || u.type === 'uvec2') {
    const a = Array.isArray(raw) ? raw : [0, 0]
    return new THREE.Vector2(a[0] ?? 0, a[1] ?? 0)
  }
  if (u.type === 'vec3' || u.type === 'ivec3' || u.type === 'uvec3') {
    const a = Array.isArray(raw) ? raw : [1, 1, 1]
    return new THREE.Vector3(conv(a[0] ?? 0), conv(a[1] ?? 0), conv(a[2] ?? 0))
  }
  if (u.type === 'vec4' || u.type === 'ivec4' || u.type === 'uvec4') {
    const a = Array.isArray(raw) ? raw : [1, 1, 1, 1]
    return new THREE.Vector4(conv(a[0] ?? 0), conv(a[1] ?? 0), conv(a[2] ?? 0), a[3] ?? 1)
  }
  if (u.type === 'mat2') return new THREE.Matrix2()
  if (u.type === 'mat3') return new THREE.Matrix3()
  if (u.type === 'mat4') return new THREE.Matrix4()
  return 0
}

function defaultBuiltinForHint(hints: string[]): BuiltinTestTexture {
  if (hints.includes('hint_screen_texture')) return 'uv-grid'
  if (hints.includes('hint_depth_texture')) return 'white'
  if (hints.includes('hint_normal')) return 'flat-normal'
  if (hints.includes('hint_default_black') || hints.includes('hint_default_transparent')) return 'black'
  if (hints.includes('hint_default_white')) return 'white'
  return 'uv-grid'
}

export async function buildGodotShaderScene(
  source: GodotShaderSource,
  signal: AbortSignal,
  initialShape: PreviewShape = 'sphere',
): Promise<{ ok: true; built: BuiltGodotShader } | { ok: false; reason: string; warnings: string[] }> {
  let code = source.embeddedCode ?? null
  if (!code && source.shaderUrl) {
    code = await fetchTextCapped(source.shaderUrl, SHADER_LIMITS.maxBytes, signal)
  }
  if (signal.aborted) return { ok: false, reason: 'aborted', warnings: [] }
  if (!code) return { ok: false, reason: 'Could not load shader bytes (missing or over 256 KB limit).', warnings: [] }

  // Fetch pre-resolved `#include` files
  const includes: Record<string, string> = {}
  await Promise.all(
    Object.entries(source.includes).map(async ([rawPath, url]) => {
      const txt = await fetchTextCapped(url, SHADER_LIMITS.maxBytes, signal)
      if (txt !== null) includes[rawPath] = txt
    }),
  )
  if (signal.aborted) return { ok: false, reason: 'aborted', warnings: [] }

  const transpiled = transpileGodotShader(code, { includes })
  if (!transpiled.ok) {
    return { ok: false, reason: transpiled.reason, warnings: transpiled.warnings }
  }

  const ownedTextures: THREE.Texture[] = []
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    ownedTextures.push(t)
    return t
  }

  // Merge ShaderMaterial parameter overrides onto parsed uniform defaults
  const overrideMap = new Map<string, boolean | number | number[]>()
  for (const p of source.materialParams ?? []) {
    if (p.value !== undefined) overrideMap.set(p.name, p.value)
  }

  const linearizeColors = transpiled.shaderType === 'spatial'
  const threeUniforms: Record<string, THREE.IUniform> = {
    TIME: { value: 0 },
    _ggResolution: { value: new THREE.Vector2(512, 512) },
    _ggLightDirView: { value: new THREE.Vector3(0.5, 0.7, 0.5).normalize() },
    _ggLightColor: { value: new THREE.Color('#ffffff') },
    _ggLightIntensity: { value: 2.2 },
    _ggAmbientSky: { value: new THREE.Color('#b8c7d9') },
    _ggAmbientGround: { value: new THREE.Color('#3b3f48') },
    _ggEnvIntensity: { value: 0.9 },
    _ggExposure: { value: 1.0 },
    LIGHT0_DIRECTION: { value: new THREE.Vector3(0.4, 0.65, -0.6).normalize() },
    LIGHT0_COLOR: { value: new THREE.Color('#fff5e6') },
    LIGHT0_ENERGY: { value: 1.0 },
  }

  if (transpiled.shaderType === 'canvas_item') {
    const baseTex = trackTex(makeTestTexture('uv-grid'))
    threeUniforms.TEXTURE = { value: baseTex }
    threeUniforms.TEXTURE_PIXEL_SIZE = { value: new THREE.Vector2(1 / 256, 1 / 256) }
    threeUniforms.SCREEN_PIXEL_SIZE = { value: new THREE.Vector2(1 / 512, 1 / 512) }
  }

  const initialValues: UniformValueMap = {}
  for (const u of transpiled.uniforms) {
    if (u.type.startsWith('sampler')) {
      const bound = source.materialTextures?.[u.name]
      let tex: THREE.Texture | null = null
      if (bound?.url) {
        tex = await loadImageTex(bound.url, u.hints.includes('source_color'), u.hints, signal)
      } else if (bound?.procedural) {
        tex = buildProceduralTexture(bound.procedural, u.hints.includes('source_color'))
      }
      if (!tex) {
        tex = makeTestTexture(defaultBuiltinForHint(u.hints))
      }
      threeUniforms[u.name] = { value: trackTex(tex) }
      initialValues[u.name] = bound?.rawPath ?? defaultBuiltinForHint(u.hints)
      continue
    }
    const effective = overrideMap.get(u.name) ?? u.defaultValue
    if (effective !== undefined) initialValues[u.name] = effective
    else if (u.type === 'bool') initialValues[u.name] = false
    else if (u.type === 'float' || u.type === 'int' || u.type === 'uint') initialValues[u.name] = u.range ? u.range.min : 0
    else if (u.type.endsWith('2')) initialValues[u.name] = [0, 0]
    else if (u.type.endsWith('3')) initialValues[u.name] = [1, 1, 1]
    else if (u.type.endsWith('4')) initialValues[u.name] = [1, 1, 1, 1]

    threeUniforms[u.name] = {
      value: makeThreeUniformValue(u, initialValues[u.name] as boolean | number | number[] | undefined, linearizeColors),
    }
  }

  if (signal.aborted) {
    for (const t of ownedTextures) t.dispose()
    return { ok: false, reason: 'aborted', warnings: [] }
  }

  const rs = transpiled.renderState
  const side: THREE.Side =
    transpiled.shaderType === 'sky'
      ? THREE.BackSide
      : transpiled.shaderType === 'canvas_item' || rs.cull === 'disabled'
        ? THREE.DoubleSide
        : rs.cull === 'front'
          ? THREE.BackSide
          : THREE.FrontSide

  const blending: THREE.Blending =
    rs.blend === 'add'
      ? THREE.AdditiveBlending
      : rs.blend === 'sub'
        ? THREE.SubtractiveBlending
        : rs.blend === 'mul'
          ? THREE.MultiplyBlending
          : THREE.NormalBlending

  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: transpiled.vertexGlsl,
    fragmentShader: transpiled.fragmentGlsl,
    uniforms: threeUniforms,
    side,
    blending,
    transparent: rs.transparent,
    depthWrite: !rs.depthDrawNever && !rs.transparent,
    depthTest: !rs.depthTestDisabled,
  })

  const root = new THREE.Group()
  const isSky = transpiled.shaderType === 'sky'
  const is2d = transpiled.shaderType === 'canvas_item'
  let currentGeo: THREE.BufferGeometry = isSky
    ? new THREE.SphereGeometry(6, 48, 32)
    : is2d
      ? new THREE.PlaneGeometry(2.0, 2.0, 32, 32)
      : makeShaderGeometry(initialShape)

  const mesh = new THREE.Mesh(currentGeo, material)
  if (!isSky) mesh.position.y = 1.0
  root.add(mesh)

  const worldLightDir = new THREE.Vector3()
  const normalMat = new THREE.Matrix3()

  return {
    ok: true,
    built: {
      scene: root,
      material,
      transpiled,
      radius: isSky ? 1.5 : 1.0,
      isSky,
      is2d,
      initialValues,
      setUniformValue: (u, val) => {
        const slot = material.uniforms[u.name]
        if (!slot) return
        slot.value = makeThreeUniformValue(u, val, linearizeColors)
      },
      setSamplerTestTexture: (uniformName, kind) => {
        const slot = material.uniforms[uniformName]
        if (!slot) return
        const next = trackTex(makeTestTexture(kind))
        slot.value = next
        if (uniformName === 'TEXTURE' && material.uniforms.TEXTURE_PIXEL_SIZE) {
          material.uniforms.TEXTURE_PIXEL_SIZE.value.set(1 / 256, 1 / 256)
        }
      },
      applyLighting: (prefs, camera) => {
        const preset = LIGHTING_PRESET_DATA[prefs.lighting.preset]
        const rotRad = (prefs.lighting.rotationDeg * Math.PI) / 180
        worldLightDir.set(preset.key.position[0], preset.key.position[1], preset.key.position[2]).normalize()
        worldLightDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), rotRad)
        normalMat.getNormalMatrix(camera.matrixWorldInverse)
        const viewDir = worldLightDir.clone().applyMatrix3(normalMat).normalize()
        material.uniforms._ggLightDirView!.value.copy(viewDir)
        material.uniforms._ggLightColor!.value.set(preset.key.color)
        material.uniforms._ggLightIntensity!.value = preset.key.intensity * 1.4
        material.uniforms._ggEnvIntensity!.value = preset.environmentIntensity
        material.uniforms._ggExposure!.value = prefs.exposure * preset.exposure
        material.uniforms._ggAmbientGround!.value.set(preset.groundColor)
        material.uniforms.LIGHT0_DIRECTION!.value.copy(worldLightDir)
      },
      setFrameState: (timeS, width, height) => {
        material.uniforms.TIME!.value = timeS
        material.uniforms._ggResolution!.value.set(Math.max(1, width), Math.max(1, height))
        if (material.uniforms.SCREEN_PIXEL_SIZE) {
          material.uniforms.SCREEN_PIXEL_SIZE.value.set(1 / Math.max(1, width), 1 / Math.max(1, height))
        }
      },
      setShape: (shape) => {
        if (isSky || is2d) return
        const next = makeShaderGeometry(shape)
        mesh.geometry = next
        currentGeo.dispose()
        currentGeo = next
      },
      dispose: () => {
        currentGeo.dispose()
        material.dispose()
        for (const t of ownedTextures) {
          if (t.image && typeof (t.image as ImageBitmap).close === 'function') (t.image as ImageBitmap).close()
          t.dispose()
        }
      },
    },
  }
}
