/**
 * Builds Three.js preview scenes & materials from a `MaterialSource` (shared by MaterialViewer
 * and PosterRenderer). Pure Three.js; disposes every texture, geometry and material on cleanup.
 */
import * as THREE from 'three'

import type { BlendMode, CullMode, PbrMaterialData, SkyMaterialData, TextureFilter } from '@/engine/scene3d'
import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from '@/engine/image/hdrExr'
import type { MaterialSource } from '@/preview/types'

import { HDR_VIEWER_MAX_PIXELS } from '../hdrTonemap'
import { buildProceduralTexture, extractChannelTexture, makeMissingTexture, makeTestTexture } from './proceduralTextures'

export type PreviewShape = 'sphere' | 'cube' | 'cylinder' | 'plane' | 'torus-knot'

export const PREVIEW_SHAPES: readonly { id: PreviewShape; label: string }[] = [
  { id: 'sphere', label: 'Sphere' },
  { id: 'cube', label: 'Cube' },
  { id: 'cylinder', label: 'Cylinder' },
  { id: 'plane', label: 'Plane' },
  { id: 'torus-knot', label: 'Torus Knot' },
]

export interface BuiltMaterial {
  scene: THREE.Group
  material: THREE.Material
  radius: number
  isSky: boolean
  is2d: boolean
  hasNormalMap: boolean
  hasHeightMap: boolean
  /** Disposes all GPU resources created for this preview. */
  dispose: () => void
  /** Rebuilds only the mesh geometry when the user switches shapes (no texture reload). */
  setShape: (shape: PreviewShape) => void
  /** Updates UV repeat multiplier (1x / 2x / 4x) live. */
  setTiling: (mult: number) => void
  /** Switches tangent-space normal map Y convention live (`gl` = +Y, `dx` = -Y). */
  setNormalFormat: (format: 'gl' | 'dx') => void
  /** Updates vertex displacement scale live when a height map is attached. */
  setDisplacementScale: (scale: number) => void
}

function makeGeometry(shape: PreviewShape, highDetail = false): THREE.BufferGeometry {
  let g: THREE.BufferGeometry
  switch (shape) {
    case 'cube':
      g = highDetail
        ? new THREE.BoxGeometry(1.5, 1.5, 1.5, 48, 48, 48)
        : new THREE.BoxGeometry(1.5, 1.5, 1.5, 16, 16, 16)
      break
    case 'cylinder':
      g = highDetail
        ? new THREE.CylinderGeometry(0.85, 0.85, 1.65, 96, 48)
        : new THREE.CylinderGeometry(0.85, 0.85, 1.65, 64, 16)
      break
    case 'plane':
      g = highDetail
        ? new THREE.PlaneGeometry(2.0, 2.0, 96, 96)
        : new THREE.PlaneGeometry(2.0, 2.0, 32, 32)
      break
    case 'torus-knot':
      g = highDetail
        ? new THREE.TorusKnotGeometry(0.62, 0.22, 192, 48)
        : new THREE.TorusKnotGeometry(0.62, 0.22, 160, 32)
      break
    default:
      g = highDetail
        ? new THREE.SphereGeometry(0.95, 128, 96)
        : new THREE.SphereGeometry(0.95, 64, 48)
      break
  }
  // AO maps in Three.js sample uv1 (or uv in newer versions); duplicating uv ensures compatibility.
  const uv = g.getAttribute('uv')
  if (uv && !g.getAttribute('uv1')) g.setAttribute('uv1', uv)
  try {
    g.computeTangents()
  } catch {
    // Non-indexed or degenerate geometry: normal maps fall back to derivative tangents.
  }
  return g
}

function applyFilter(tex: THREE.Texture, filter: TextureFilter): void {
  if (filter === 'nearest') {
    tex.magFilter = THREE.NearestFilter
    tex.minFilter = THREE.NearestFilter
    tex.generateMipmaps = false
  } else if (filter === 'nearest-mipmap' || filter === 'nearest-mipmap-aniso') {
    tex.magFilter = THREE.NearestFilter
    tex.minFilter = THREE.NearestMipmapLinearFilter
  } else if (filter === 'linear') {
    tex.magFilter = THREE.LinearFilter
    tex.minFilter = THREE.LinearFilter
    tex.generateMipmaps = false
  } else {
    tex.magFilter = THREE.LinearFilter
    tex.minFilter = THREE.LinearMipmapLinearFilter
  }
}

function toThreeSide(cull: CullMode): THREE.Side {
  if (cull === 'front') return THREE.BackSide
  if (cull === 'disabled') return THREE.DoubleSide
  return THREE.FrontSide
}

function toThreeBlending(blend: BlendMode): THREE.Blending {
  if (blend === 'add') return THREE.AdditiveBlending
  if (blend === 'sub') return THREE.SubtractiveBlending
  if (blend === 'mul') return THREE.MultiplyBlending
  return THREE.NormalBlending
}

async function loadImageTexture(url: string, srgb: boolean, signal: AbortSignal, flipY = true): Promise<THREE.Texture | null> {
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
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.flipY = flipY
  tex.needsUpdate = true
  return tex
}

async function loadHdrPanoramaTexture(url: string, format: 'hdr' | 'exr', signal: AbortSignal): Promise<THREE.Texture | null> {
  const res = await fetch(url, { signal })
  if (!res.ok) return null
  const buffer = await res.arrayBuffer()
  if (signal.aborted) return null

  const headerSlice = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, HDR_HEADER_MAX_BYTES))
  const header = readHdrExrInfo(headerSlice, format)
  if (header.width * header.height > HDR_VIEWER_MAX_PIXELS) return null

  try {
    let parsed: {
      width: number
      height: number
      data: Float32Array | Uint16Array
      format?: THREE.PixelFormat
      colorSpace?: THREE.ColorSpace
      flipY?: boolean
    }
    if (format === 'exr') {
      const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader.js')
      const loader = new EXRLoader()
      loader.setDataType(THREE.FloatType)
      parsed = loader.parse(buffer) as unknown as typeof parsed
    } else {
      const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js')
      const loader = new HDRLoader()
      loader.setDataType(THREE.FloatType)
      parsed = loader.parse(buffer) as unknown as typeof parsed
    }
    if (signal.aborted) return null
    const tex = new THREE.DataTexture(
      parsed.data,
      parsed.width,
      parsed.height,
      parsed.format ?? THREE.RGBAFormat,
      THREE.FloatType,
    )
    tex.mapping = THREE.EquirectangularReflectionMapping
    tex.colorSpace = parsed.colorSpace ?? THREE.LinearSRGBColorSpace
    tex.flipY = parsed.flipY ?? (format === 'hdr')
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.needsUpdate = true
    return tex
  } catch {
    return null
  }
}

function buildSkyMaterial(sky: SkyMaterialData, panoTex: THREE.Texture | null): THREE.Material {
  if (sky.materialType === 'PanoramaSkyMaterial' && panoTex) {
    panoTex.mapping = THREE.EquirectangularReflectionMapping
    return new THREE.MeshBasicMaterial({ map: panoTex, side: THREE.BackSide })
  }
  const [stR, stG, stB] = sky.skyTopColor
  const [shR, shG, shB] = sky.skyHorizonColor
  const [gbR, gbG, gbB] = sky.groundBottomColor
  const [ghR, ghG, ghB] = sky.groundHorizonColor
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uSkyTop: { value: new THREE.Color(stR, stG, stB) },
      uSkyHorizon: { value: new THREE.Color(shR, shG, shB) },
      uSkyCurve: { value: sky.skyCurve },
      uGroundBottom: { value: new THREE.Color(gbR, gbG, gbB) },
      uGroundHorizon: { value: new THREE.Color(ghR, ghG, ghB) },
      uGroundCurve: { value: sky.groundCurve },
      uEnergy: { value: sky.energyMultiplier },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform float uSkyCurve;
      uniform vec3 uGroundBottom;
      uniform vec3 uGroundHorizon;
      uniform float uGroundCurve;
      uniform float uEnergy;
      varying vec3 vDir;
      void main() {
        float y = normalize(vDir).y;
        vec3 col;
        if (y >= 0.0) {
          float t = 1.0 - pow(1.0 - clamp(y, 0.0, 1.0), 1.0 / max(uSkyCurve, 0.001));
          col = mix(uSkyHorizon, uSkyTop, t);
        } else {
          float t = 1.0 - pow(1.0 - clamp(-y, 0.0, 1.0), 1.0 / max(uGroundCurve, 0.001));
          col = mix(uGroundHorizon, uGroundBottom, t);
        }
        gl_FragColor = vec4(col * uEnergy, 1.0);
      }
    `,
  })
}

function disposeTexture(t: THREE.Texture): void {
  if (t.image && typeof (t.image as ImageBitmap).close === 'function') (t.image as ImageBitmap).close()
  t.dispose()
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min))

export interface DetailUniforms {
  [uniform: string]: THREE.IUniform
  uDetailAlbedo: { value: THREE.Texture }
  uDetailMask: { value: THREE.Texture }
  uDetailNormal: { value: THREE.Texture }
  uHasDetailAlbedo: { value: number }
  uHasDetailMask: { value: number }
  uHasDetailNormal: { value: number }
  uBaseUvScale: { value: THREE.Vector2 }
  uBaseUvOffset: { value: THREE.Vector2 }
  uDetailUvScale: { value: THREE.Vector2 }
  uDetailUvOffset: { value: THREE.Vector2 }
  uDetailBlendMode: { value: number }
  uDetailNormalScale: { value: THREE.Vector2 }
}

const DETAIL_BLEND_INDEX: Readonly<Record<'mix' | 'add' | 'sub' | 'mul', number>> = {
  mix: 0,
  add: 1,
  sub: 2,
  mul: 3,
}

function makeWhiteFallbackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat)
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

function attachDetailMapShader(mat: THREE.MeshPhysicalMaterial, uniforms: DetailUniforms): void {
  mat.userData.detailUniforms = uniforms
  mat.customProgramCacheKey = () => 'gg-pbr-detail-v2'
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec2 uBaseUvScale;
uniform vec2 uBaseUvOffset;
uniform vec2 uDetailUvScale;
uniform vec2 uDetailUvOffset;
varying vec2 vDetailUv;
varying vec2 vDetailBaseUv;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
  vDetailBaseUv = uv * uBaseUvScale + uBaseUvOffset;
  vDetailUv = uv * uDetailUvScale + uDetailUvOffset;`,
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uDetailAlbedo;
uniform sampler2D uDetailMask;
uniform sampler2D uDetailNormal;
uniform int uHasDetailAlbedo;
uniform int uHasDetailMask;
uniform int uHasDetailNormal;
uniform int uDetailBlendMode;
uniform vec2 uDetailNormalScale;
varying vec2 vDetailUv;
varying vec2 vDetailBaseUv;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
if (uHasDetailAlbedo == 1) {
  float ggMask = uHasDetailMask == 1 ? texture2D(uDetailMask, vDetailBaseUv).r : 1.0;
  vec3 ggDet = texture2D(uDetailAlbedo, vDetailUv).rgb;
  if (uDetailBlendMode == 1) {
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb + ggDet, ggMask);
  } else if (uDetailBlendMode == 2) {
    diffuseColor.rgb = mix(diffuseColor.rgb, max(diffuseColor.rgb - ggDet, vec3(0.0)), ggMask);
  } else if (uDetailBlendMode == 3) {
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * ggDet, ggMask);
  } else {
    diffuseColor.rgb = mix(diffuseColor.rgb, ggDet, ggMask);
  }
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
if (uHasDetailNormal == 1) {
  float ggNMask = uHasDetailMask == 1 ? texture2D(uDetailMask, vDetailBaseUv).r : 1.0;
  vec3 ggDN = texture2D(uDetailNormal, vDetailUv).xyz * 2.0 - 1.0;
  ggDN.xy *= uDetailNormalScale * ggNMask;
  // Schüler cotangent frame matching Three.js getTangentFrame(-vViewPosition, normal, uv)
  vec3 ggQ0 = dFdx(-vViewPosition.xyz);
  vec3 ggQ1 = dFdy(-vViewPosition.xyz);
  vec2 ggSt0 = dFdx(vDetailUv);
  vec2 ggSt1 = dFdy(vDetailUv);
  vec3 ggN = normalize(normal);
  vec3 ggQ1perp = cross(ggQ1, ggN);
  vec3 ggQ0perp = cross(ggN, ggQ0);
  vec3 ggT = ggQ1perp * ggSt0.x + ggQ0perp * ggSt1.x;
  vec3 ggB = ggQ1perp * ggSt0.y + ggQ0perp * ggSt1.y;
  float ggDet = max(dot(ggT, ggT), dot(ggB, ggB));
  if (ggDet > 1e-10) {
    float ggScale = inversesqrt(ggDet);
    mat3 ggTbn = mat3(ggT * ggScale, ggB * ggScale, ggN);
    normal = normalize(ggTbn * normalize(vec3(ggDN.xy, max(ggDN.z, 0.001))));
  }
}`,
      )
  }
}

/** Builds a Three.js PBR material (StandardMaterial3D / ORMMaterial3D) from resolved textures. */
export async function buildPbrMaterial(
  pbr: PbrMaterialData,
  textures: MaterialSource['textures'],
  signal: AbortSignal,
  options?: { flipY?: boolean },
): Promise<{
  material: THREE.Material
  ownedTextures: THREE.Texture[]
  uvScaledTextures: THREE.Texture[]
  hasNormalMap: boolean
  hasHeightMap: boolean
  detailUniforms?: DetailUniforms
}> {
  const flipY = options?.flipY ?? true
  const ownedTextures: THREE.Texture[] = []
  const uvScaledTextures: THREE.Texture[] = []
  const ac = new AbortController()
  const onParentAbort = () => ac.abort()
  if (signal.aborted) ac.abort()
  else signal.addEventListener('abort', onParentAbort, { once: true })

  const track = <T extends THREE.Texture>(t: T, scaleUv = true): T => {
    ownedTextures.push(t)
    if (scaleUv) uvScaledTextures.push(t)
    return t
  }

  const loadSlot = async (
    slot: string,
    srgb: boolean,
    filter?: TextureFilter,
    uvScale?: [number, number, number],
    uvOffset?: [number, number, number],
    scaleUv = true,
  ): Promise<THREE.Texture | null> => {
    const entry = textures[slot]
    if (!entry) return null
    try {
      let tex: THREE.Texture | null = null
      if (entry.url) tex = await loadImageTexture(entry.url, srgb, ac.signal, flipY)
      else if (entry.procedural) tex = buildProceduralTexture(entry.procedural, srgb)
      if (!tex) return null
      if (ac.signal.aborted) {
        disposeTexture(tex)
        return null
      }
      if (filter) applyFilter(tex, filter)
      if (uvScale) tex.repeat.set(uvScale[0], uvScale[1])
      if (uvOffset) tex.offset.set(uvOffset[0], uvOffset[1])
      return track(tex, scaleUv)
    } catch (err) {
      ac.abort()
      throw err
    }
  }

  try {
    const settled = await Promise.allSettled([
      loadSlot('albedo', true, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset),
      loadSlot('orm', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset),
      loadSlot('metallic', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset),
      loadSlot('roughness', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset),
      pbr.normalEnabled ? loadSlot('normal', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.emissionEnabled ? loadSlot('emission', true, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.aoEnabled ? loadSlot('ao', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.clearcoatEnabled ? loadSlot('clearcoat', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.heightEnabled ? loadSlot('height', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.opacityMapEnabled ? loadSlot('opacity', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.transmissionEnabled ? loadSlot('transmission', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.sheenEnabled ? loadSlot('sheen', true, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.anisotropyEnabled ? loadSlot('anisotropy', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.detailEnabled ? loadSlot('detailAlbedo', true, pbr.textureFilter, undefined, undefined, false) : Promise.resolve(null),
      pbr.detailEnabled ? loadSlot('detailMask', false, pbr.textureFilter, pbr.uv1Scale, pbr.uv1Offset) : Promise.resolve(null),
      pbr.detailEnabled ? loadSlot('detailNormal', false, pbr.textureFilter, undefined, undefined, false) : Promise.resolve(null),
    ])

    const rejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (rejected) throw rejected.reason
    if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError')

    const [
      albedoTex,
      ormTex,
      metalRaw,
      roughRaw,
      normalTex,
      emissionTex,
      aoRaw,
      clearcoatTex,
      heightTex,
      opacityTex,
      transmissionTex,
      sheenTex,
      anisotropyTex,
      detailAlbedoTex,
      detailMaskTex,
      detailNormalTex,
    ] = settled.map((r) => (r as PromiseFulfilledResult<THREE.Texture | null>).value)

    const missingAlbedo = !albedoTex && Boolean(pbr.hasAlbedoTexture)
    const mapTex = albedoTex ?? (missingAlbedo ? track(makeMissingTexture()) : null)
    const [ar, ag, ab, aa] = pbr.albedoColor
    const color = new THREE.Color().setRGB(ar, ag, ab, THREE.SRGBColorSpace)
    const side = toThreeSide(pbr.cullMode)
    const blending = toThreeBlending(pbr.blendMode)
    const usePhysicalTransmission =
      pbr.shadingMode !== 'unshaded' &&
      Boolean(pbr.transmissionEnabled) &&
      (pbr.transmission ?? 0) > 0 &&
      !opacityTex &&
      pbr.transparency !== 'alpha-scissor' &&
      pbr.transparency !== 'alpha-hash'
    const transparent = usePhysicalTransmission
      ? false
      : pbr.transparency === 'alpha' || pbr.transparency === 'alpha-depth-pre-pass' || pbr.blendMode !== 'mix' || Boolean(opacityTex)
    const effectiveOpacity = usePhysicalTransmission ? 1 : aa
    const alphaTest = pbr.transparency === 'alpha-scissor' ? pbr.alphaScissorThreshold : 0
    const alphaHash = pbr.transparency === 'alpha-hash'

    let material: THREE.Material
    let detailUniforms: DetailUniforms | undefined
    if (pbr.shadingMode === 'unshaded') {
      material = new THREE.MeshBasicMaterial({
        color,
        opacity: aa,
        transparent,
        alphaTest,
        side,
        blending,
        ...(mapTex ? { map: mapTex } : {}),
      })
    } else {
      let metalnessMap: THREE.Texture | null = ormTex
      let roughnessMap: THREE.Texture | null = ormTex
      let aoMap: THREE.Texture | null = pbr.aoEnabled && ormTex ? ormTex : null

      if (!metalnessMap && metalRaw) {
        metalnessMap = pbr.metallicTextureChannel === 2 ? metalRaw : track(extractChannelTexture(metalRaw, pbr.metallicTextureChannel) ?? metalRaw)
      }
      if (!roughnessMap && roughRaw) {
        roughnessMap = pbr.roughnessTextureChannel === 1 ? roughRaw : track(extractChannelTexture(roughRaw, pbr.roughnessTextureChannel) ?? roughRaw)
      }
      if (!aoMap && aoRaw) {
        aoMap = pbr.aoTextureChannel === 0 ? aoRaw : track(extractChannelTexture(aoRaw, pbr.aoTextureChannel) ?? aoRaw)
      }

      const [er, eg, eb] = pbr.emissionColor
      const emissive = pbr.emissionEnabled ? new THREE.Color().setRGB(er, eg, eb, THREE.SRGBColorSpace) : new THREE.Color(0x000000)

      const normalY = pbr.normalFormat === 'dx' ? -pbr.normalScale : pbr.normalScale
      const dispScale = pbr.heightScale ?? 0.08
      const physMat = new THREE.MeshPhysicalMaterial({
        color,
        opacity: effectiveOpacity,
        transparent,
        alphaTest,
        alphaHash,
        side,
        blending,
        metalness: pbr.metallic,
        roughness: pbr.roughness,
        specularIntensity: pbr.metallicSpecular * 2,
        ...(mapTex ? { map: mapTex } : {}),
        ...(metalnessMap ? { metalnessMap } : {}),
        ...(roughnessMap ? { roughnessMap } : {}),
        ...(normalTex ? { normalMap: normalTex, normalScale: new THREE.Vector2(pbr.normalScale, normalY) } : {}),
        ...(heightTex ? { displacementMap: heightTex, displacementScale: dispScale, displacementBias: -dispScale * 0.5 } : {}),
        ...(opacityTex ? { alphaMap: opacityTex } : {}),
        ...(pbr.emissionEnabled ? { emissive, emissiveIntensity: pbr.emissionEnergy, ...(emissionTex ? { emissiveMap: emissionTex } : {}) } : {}),
        ...(aoMap ? { aoMap, aoMapIntensity: Math.max(0.25, 1 - pbr.aoLightAffect) } : {}),
        ...(pbr.clearcoatEnabled
          ? {
              clearcoat: pbr.clearcoat,
              clearcoatRoughness: pbr.clearcoatRoughness,
              ...(clearcoatTex ? { clearcoatMap: clearcoatTex } : {}),
            }
          : {}),
        ...(pbr.transmissionEnabled
          ? {
              transmission: clamp(pbr.transmission ?? 0.85, 0, 1),
              ior: clamp(pbr.ior ?? 1.5, 1, 2.333),
              thickness: clamp(pbr.thickness ?? 0.5, 0, 5),
              ...(transmissionTex ? { transmissionMap: transmissionTex } : {}),
            }
          : {}),
        ...(pbr.sheenEnabled
          ? {
              sheen: clamp(pbr.sheen ?? 1, 0, 1),
              sheenRoughness: clamp(pbr.sheenRoughness ?? 0.5, 0, 1),
              sheenColor: pbr.sheenColor
                ? new THREE.Color().setRGB(pbr.sheenColor[0], pbr.sheenColor[1], pbr.sheenColor[2], THREE.SRGBColorSpace)
                : new THREE.Color(1, 1, 1),
              ...(sheenTex ? { sheenColorMap: sheenTex } : {}),
            }
          : pbr.rimEnabled
            ? { sheen: Math.min(1, pbr.rim), sheenRoughness: 0.4, sheenColor: color.clone().lerp(new THREE.Color(1, 1, 1), 1 - pbr.rimTint) }
            : {}),
        ...(pbr.anisotropyEnabled
          ? {
              anisotropy: clamp(Math.abs(pbr.anisotropy ?? 0.5), 0, 1),
              anisotropyRotation: pbr.anisotropyRotation ?? 0,
              ...(anisotropyTex ? { anisotropyMap: anisotropyTex } : {}),
            }
          : {}),
      })

      if (pbr.detailEnabled && (detailAlbedoTex || detailNormalTex)) {
        const fallbackTex = track(makeWhiteFallbackTexture(), false)
        const dScale = pbr.detailNormalScale ?? 1
        detailUniforms = {
          uDetailAlbedo: { value: detailAlbedoTex ?? fallbackTex },
          uDetailMask: { value: detailMaskTex ?? fallbackTex },
          uDetailNormal: { value: detailNormalTex ?? fallbackTex },
          uHasDetailAlbedo: { value: detailAlbedoTex ? 1 : 0 },
          uHasDetailMask: { value: detailMaskTex ? 1 : 0 },
          uHasDetailNormal: { value: detailNormalTex ? 1 : 0 },
          uBaseUvScale: { value: new THREE.Vector2(pbr.uv1Scale[0], pbr.uv1Scale[1]) },
          uBaseUvOffset: { value: new THREE.Vector2(pbr.uv1Offset[0], pbr.uv1Offset[1]) },
          uDetailUvScale: { value: new THREE.Vector2(pbr.detailUvScale?.[0] ?? 4, pbr.detailUvScale?.[1] ?? 4) },
          uDetailUvOffset: { value: new THREE.Vector2(pbr.detailUvOffset?.[0] ?? 0, pbr.detailUvOffset?.[1] ?? 0) },
          uDetailBlendMode: { value: DETAIL_BLEND_INDEX[pbr.detailBlendMode ?? 'mix'] },
          uDetailNormalScale: { value: new THREE.Vector2(dScale, pbr.normalFormat === 'dx' ? -dScale : dScale) },
        }
        attachDetailMapShader(physMat, detailUniforms)
      }

      material = physMat
    }

    return {
      material,
      ownedTextures,
      uvScaledTextures,
      hasNormalMap: Boolean(normalTex || detailNormalTex),
      hasHeightMap: Boolean(heightTex),
      ...(detailUniforms ? { detailUniforms } : {}),
    }
  } catch (err) {
    ac.abort()
    for (const t of ownedTextures) disposeTexture(t)
    throw err
  } finally {
    signal.removeEventListener('abort', onParentAbort)
  }
}

export async function buildMaterialScene(
  source: MaterialSource,
  signal: AbortSignal,
  initialShape: PreviewShape = 'sphere',
): Promise<BuiltMaterial> {
  const ownedTextures: THREE.Texture[] = []
  const uvScaledTextures: THREE.Texture[] = []
  const track = <T extends THREE.Texture>(t: T, scaleUv = true): T => {
    ownedTextures.push(t)
    if (scaleUv) uvScaledTextures.push(t)
    return t
  }

  const loadSlot = async (slot: string, srgb: boolean, filter?: TextureFilter, uvScale?: [number, number, number], uvOffset?: [number, number, number]): Promise<THREE.Texture | null> => {
    const entry = source.textures[slot]
    if (!entry) return null
    let tex: THREE.Texture | null = null
    if (entry.url) tex = await loadImageTexture(entry.url, srgb, signal)
    else if (entry.procedural) tex = buildProceduralTexture(entry.procedural, srgb)
    if (!tex) return null
    if (filter) applyFilter(tex, filter)
    if (uvScale) tex.repeat.set(uvScale[0], uvScale[1])
    if (uvOffset) tex.offset.set(uvOffset[0], uvOffset[1])
    return track(tex)
  }

  const matData = source.material
  const root = new THREE.Group()
  let threeMat: THREE.Material
  let isSky = false
  let is2d = false
  let baseUvScale: [number, number] = [1, 1]

  if (matData.materialType === 'ProceduralSkyMaterial' || matData.materialType === 'PanoramaSkyMaterial' || matData.materialType === 'PhysicalSkyMaterial') {
    isSky = true
    let pano: THREE.Texture | null = null
    if (matData.materialType === 'PanoramaSkyMaterial') {
      const panoEntry = source.textures.panorama
      const hdrMatch = panoEntry?.rawPath?.match(/\.(hdr|exr)$/i)
      if (panoEntry?.url && hdrMatch) {
        pano = await loadHdrPanoramaTexture(panoEntry.url, hdrMatch[1]!.toLowerCase() as 'hdr' | 'exr', signal)
        if (pano) track(pano, false)
      } else {
        pano = await loadSlot('panorama', true)
      }
    }
    threeMat = buildSkyMaterial(matData, pano)
    const geo = new THREE.SphereGeometry(6, 48, 32)
    const mesh = new THREE.Mesh(geo, threeMat)
    root.add(mesh)
    return {
      scene: root,
      material: threeMat,
      radius: 1.5,
      isSky: true,
      is2d: false,
      hasNormalMap: false,
      hasHeightMap: false,
      setShape: () => undefined,
      setTiling: () => undefined,
      setNormalFormat: () => undefined,
      setDisplacementScale: () => undefined,
      dispose: () => {
        geo.dispose()
        threeMat.dispose()
        for (const t of ownedTextures) disposeTexture(t)
      },
    }
  }

  if (matData.materialType === 'CanvasItemMaterial') {
    is2d = true
    const testTex = track(makeTestTexture('soft-circle'), false)
    threeMat = new THREE.MeshBasicMaterial({
      map: testTex,
      transparent: true,
      side: THREE.DoubleSide,
      blending: toThreeBlending(matData.blendMode),
      premultipliedAlpha: matData.blendMode === 'premult-alpha',
    })
    const geo = new THREE.PlaneGeometry(1.8, 1.8)
    const mesh = new THREE.Mesh(geo, threeMat)
    mesh.position.y = 1.0
    root.add(mesh)
    return {
      scene: root,
      material: threeMat,
      radius: 1.2,
      isSky: false,
      is2d: true,
      hasNormalMap: false,
      hasHeightMap: false,
      setShape: () => undefined,
      setTiling: () => undefined,
      setNormalFormat: () => undefined,
      setDisplacementScale: () => undefined,
      dispose: () => {
        geo.dispose()
        threeMat.dispose()
        for (const t of ownedTextures) disposeTexture(t)
      },
    }
  }

  // PBR 3D material: StandardMaterial3D or ORMMaterial3D
  const pbr: PbrMaterialData = matData as PbrMaterialData
  baseUvScale = [pbr.uv1Scale[0], pbr.uv1Scale[1]]
  const builtPbr = await buildPbrMaterial(pbr, source.textures, signal)
  threeMat = builtPbr.material
  ownedTextures.push(...builtPbr.ownedTextures)
  uvScaledTextures.push(...builtPbr.uvScaledTextures)
  const detailUniforms = builtPbr.detailUniforms
  const baseDetailScale: [number, number] = [
    pbr.detailUvScale?.[0] ?? 4,
    pbr.detailUvScale?.[1] ?? 4,
  ]

  let currentGeo = makeGeometry(initialShape, builtPbr.hasHeightMap)
  const mesh = new THREE.Mesh(currentGeo, threeMat)
  mesh.position.y = 1.0
  mesh.castShadow = true
  mesh.receiveShadow = true
  root.add(mesh)

  return {
    scene: root,
    material: threeMat,
    radius: 1.0,
    isSky,
    is2d,
    hasNormalMap: builtPbr.hasNormalMap,
    hasHeightMap: builtPbr.hasHeightMap,
    setShape: (nextShape: PreviewShape) => {
      const nextGeo = makeGeometry(nextShape, builtPbr.hasHeightMap)
      mesh.geometry = nextGeo
      currentGeo.dispose()
      currentGeo = nextGeo
    },
    setTiling: (mult: number) => {
      for (const t of uvScaledTextures) {
        t.repeat.set(baseUvScale[0] * mult, baseUvScale[1] * mult)
        t.needsUpdate = true
      }
      if (detailUniforms) {
        detailUniforms.uBaseUvScale.value.set(baseUvScale[0] * mult, baseUvScale[1] * mult)
        detailUniforms.uDetailUvScale.value.set(baseDetailScale[0] * mult, baseDetailScale[1] * mult)
      }
    },
    setNormalFormat: (format: 'gl' | 'dx') => {
      if (threeMat instanceof THREE.MeshPhysicalMaterial && threeMat.normalMap) {
        threeMat.normalScale.set(pbr.normalScale, format === 'dx' ? -pbr.normalScale : pbr.normalScale)
        threeMat.needsUpdate = true
      }
      if (detailUniforms) {
        const dScale = pbr.detailNormalScale ?? 1
        detailUniforms.uDetailNormalScale.value.set(dScale, format === 'dx' ? -dScale : dScale)
      }
    },
    setDisplacementScale: (scale: number) => {
      if (threeMat instanceof THREE.MeshPhysicalMaterial && threeMat.displacementMap) {
        const clamped = Math.max(0, Math.min(0.3, Number.isFinite(scale) ? scale : 0))
        threeMat.displacementScale = clamped
        threeMat.displacementBias = -clamped * 0.5
      }
    },
    dispose: () => {
      currentGeo.dispose()
      threeMat.dispose()
      for (const t of ownedTextures) disposeTexture(t)
    },
  }
}
