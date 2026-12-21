/**
 * Subject-only Three.js view-mode overrides (`shaded`, `wireframe`, `normals`, `uv`,
 * `albedo`, `roughness`, `metalness`, `ao`, `texel-density`).
 * Replaces `scene.overrideMaterial` so ground planes, shadow catchers, grids, and axes helpers
 * keep their own appearance. Never disposes borrowed textures owned by original materials.
 */
import * as THREE from 'three'

import type { ViewportPrefs } from '@/preview/viewport'

type MaterialWithMaps = THREE.Material & {
  color?: THREE.Color
  map?: THREE.Texture | null
  alphaMap?: THREE.Texture | null
  normalMap?: THREE.Texture | null
  roughnessMap?: THREE.Texture | null
  metalnessMap?: THREE.Texture | null
  aoMap?: THREE.Texture | null
  roughness?: number
  metalness?: number
  aoMapIntensity?: number
  vertexColors?: boolean
}

const CHANNEL_INDEX: Readonly<Record<'r' | 'g' | 'b', number>> = { r: 0, g: 1, b: 2 }

function makeWhiteFallbackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat)
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

function uvTransformOf(tex: THREE.Texture | null | undefined): THREE.Matrix3 {
  if (!tex) return new THREE.Matrix3()
  if (tex.matrixAutoUpdate) tex.updateMatrix()
  return tex.matrix.clone()
}

function textureDimension(tex: THREE.Texture | null | undefined): number {
  const img = tex?.image as { width?: number; height?: number } | undefined
  if (img && typeof img.width === 'number' && typeof img.height === 'number' && img.width > 0 && img.height > 0) {
    return Math.sqrt(img.width * img.height)
  }
  return 0
}

function resolveTextureResolution(orig: THREE.Material): { res: number; tex: THREE.Texture | null } {
  const m = orig as MaterialWithMaps
  const candidates = [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]
  for (const tex of candidates) {
    const dim = textureDimension(tex)
    if (dim > 0) return { res: dim, tex: tex ?? null }
  }
  return { res: 1024, tex: candidates.find(Boolean) ?? null }
}

const LOOKDEV_VERT = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform mat3 uUvTransform;
varying vec2 vUv;
void main() {
  #ifdef USE_UV1
    vUv = (uUvTransform * vec3(uv1, 1.0)).xy;
  #else
    vUv = (uUvTransform * vec3(uv, 1.0)).xy;
  #endif
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
}
`

const CHANNEL_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform int uHasMap;
uniform int uChannel;
uniform float uScalar;
uniform int uMode;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(uMap, vUv);
  float c = uChannel == 0 ? s.r : (uChannel == 1 ? s.g : s.b);
  float val = uMode == 1
    ? (uHasMap == 1 ? mix(1.0, c, uScalar) : 1.0)
    : clamp(uScalar * (uHasMap == 1 ? c : 1.0), 0.0, 1.0);
  gl_FragColor = vec4(vec3(val), 1.0);
}
`

const TEXEL_DENSITY_VERT = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform mat3 uUvTransform;
varying vec2 vUv;
varying vec3 vWorldPos;
void main() {
  vUv = (uUvTransform * vec3(uv, 1.0)).xy;
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 localPos = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    localPos = instanceMatrix * localPos;
  #endif
  vWorldPos = (modelMatrix * localPos).xyz;
  #include <project_vertex>
}
`

const TEXEL_DENSITY_FRAG = /* glsl */ `
uniform float uTexRes;
varying vec2 vUv;
varying vec3 vWorldPos;

vec3 rampColor(float t) {
  vec3 c0 = vec3(0.114, 0.306, 0.847); // 128 px/m blue
  vec3 c1 = vec3(0.024, 0.714, 0.831); // 256 px/m cyan
  vec3 c2 = vec3(0.133, 0.773, 0.369); // 512 px/m green
  vec3 c3 = vec3(0.918, 0.702, 0.031); // 1024 px/m yellow
  vec3 c4 = vec3(0.937, 0.267, 0.267); // 2048+ px/m red
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) * 4.0);
  return mix(c3, c4, (t - 0.75) * 4.0);
}

void main() {
  vec2 duvdx = dFdx(vUv);
  vec2 duvdy = dFdy(vUv);
  vec3 dpdx = dFdx(vWorldPos);
  vec3 dpdy = dFdy(vWorldPos);
  float uvArea = abs(duvdx.x * duvdy.y - duvdx.y * duvdy.x);
  float worldArea = length(cross(dpdx, dpdy));
  float uvPerMeter = worldArea > 1e-10 ? sqrt(uvArea / worldArea) : 0.0;
  float texelsPerMeter = uvPerMeter * uTexRes;
  float t = clamp((log2(max(texelsPerMeter, 1.0)) - 7.0) / 4.0, 0.0, 1.0);
  vec2 cell = floor(vUv * 8.0);
  float checker = mod(cell.x + cell.y, 2.0) < 0.5 ? 0.88 : 1.0;
  gl_FragColor = vec4(rampColor(t) * checker, 1.0);
}
`

function createChannelDebugMaterial(opts: {
  map: THREE.Texture | null
  fallbackTex: THREE.DataTexture
  channel: 'r' | 'g' | 'b'
  scalar: number
  mode: 'multiply' | 'ao'
  useUv1: boolean
  side: THREE.Side
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: opts.side,
    ...(opts.useUv1 ? { defines: { USE_UV1: '' } } : {}),
    uniforms: {
      uMap: { value: opts.map ?? opts.fallbackTex },
      uHasMap: { value: opts.map ? 1 : 0 },
      uChannel: { value: CHANNEL_INDEX[opts.channel] },
      uScalar: { value: opts.scalar },
      uMode: { value: opts.mode === 'ao' ? 1 : 0 },
      uUvTransform: { value: uvTransformOf(opts.map) },
    },
    vertexShader: LOOKDEV_VERT,
    fragmentShader: CHANNEL_FRAG,
  })
}

function buildLookdevOverride(
  orig: THREE.Material,
  mode: 'albedo' | 'roughness' | 'metalness' | 'ao' | 'texel-density',
  hasUv1: boolean,
  fallbackTex: THREE.DataTexture,
): THREE.Material {
  const m = orig as MaterialWithMaps
  if (mode === 'albedo') {
    return new THREE.MeshBasicMaterial({
      color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
      map: m.map ?? null,
      vertexColors: Boolean(m.vertexColors),
      side: orig.side,
      alphaMap: m.alphaMap ?? null,
      alphaTest: orig.alphaTest,
      transparent: orig.transparent,
      opacity: orig.opacity,
      toneMapped: false,
    })
  }
  if (mode === 'roughness') {
    return createChannelDebugMaterial({
      map: m.roughnessMap ?? null,
      fallbackTex,
      channel: 'g',
      scalar: typeof m.roughness === 'number' ? m.roughness : 1.0,
      mode: 'multiply',
      useUv1: hasUv1 && m.roughnessMap?.channel === 1,
      side: orig.side,
    })
  }
  if (mode === 'metalness') {
    return createChannelDebugMaterial({
      map: m.metalnessMap ?? null,
      fallbackTex,
      channel: 'b',
      scalar: typeof m.metalness === 'number' ? m.metalness : 0.0,
      mode: 'multiply',
      useUv1: hasUv1 && m.metalnessMap?.channel === 1,
      side: orig.side,
    })
  }
  if (mode === 'ao') {
    return createChannelDebugMaterial({
      map: m.aoMap ?? null,
      fallbackTex,
      channel: 'r',
      scalar: typeof m.aoMapIntensity === 'number' ? m.aoMapIntensity : 1.0,
      mode: 'ao',
      useUv1: hasUv1 && m.aoMap?.channel === 1,
      side: orig.side,
    })
  }
  const { res, tex } = resolveTextureResolution(orig)
  return new THREE.ShaderMaterial({
    side: orig.side,
    uniforms: {
      uTexRes: { value: res },
      uUvTransform: { value: uvTransformOf(tex) },
    },
    vertexShader: TEXEL_DENSITY_VERT,
    fragmentShader: TEXEL_DENSITY_FRAG,
  })
}

/**
 * Applies `mode` strictly to meshes under `root` and returns a cleanup callback that restores the
 * original mesh materials / wireframe flags and disposes any temporary override resources.
 */
export function applySubjectViewMode(
  root: THREE.Object3D,
  mode: ViewportPrefs['viewMode'],
  makeUvTex: () => THREE.Texture,
): () => void {
  if (mode === 'wireframe') {
    const savedWireframe = new Map<THREE.Material, boolean>()
    root.traverse((o) => {
      const mats = (o as THREE.Mesh).material
      for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
        if ('wireframe' in m && !savedWireframe.has(m)) {
          const wm = m as THREE.MeshBasicMaterial
          savedWireframe.set(m, wm.wireframe)
          wm.wireframe = true
        }
      }
    })
    return () => {
      for (const [m, prev] of savedWireframe) {
        ;(m as THREE.MeshBasicMaterial).wireframe = prev
      }
    }
  }

  if (mode === 'normals' || mode === 'uv') {
    const uvTex = mode === 'uv' ? makeUvTex() : null
    const overrideMat =
      mode === 'normals'
        ? new THREE.MeshNormalMaterial()
        : new THREE.MeshBasicMaterial({ map: uvTex! })
    const savedMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
    root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      savedMats.set(m, m.material)
      m.material = overrideMat
    })
    return () => {
      for (const [m, prev] of savedMats) {
        m.material = prev
      }
      uvTex?.dispose()
      overrideMat.dispose()
    }
  }

  if (
    mode === 'albedo' ||
    mode === 'roughness' ||
    mode === 'metalness' ||
    mode === 'ao' ||
    mode === 'texel-density'
  ) {
    const fallbackTex = makeWhiteFallbackTexture()
    const cache = new Map<string, THREE.Material>()
    const created: THREE.Material[] = []
    const savedMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()

    const getOverride = (orig: THREE.Material, hasUv1: boolean): THREE.Material => {
      const key = `${orig.uuid}:${hasUv1 ? 1 : 0}`
      const hit = cache.get(key)
      if (hit) return hit
      const next = buildLookdevOverride(orig, mode, hasUv1, fallbackTex)
      cache.set(key, next)
      created.push(next)
      return next
    }

    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const orig = mesh.material
      if (!orig) return
      const hasUv1 = Boolean(mesh.geometry?.getAttribute('uv1'))
      savedMats.set(mesh, orig)
      mesh.material = Array.isArray(orig)
        ? orig.map((entry) => getOverride(entry, hasUv1))
        : getOverride(orig, hasUv1)
    })

    return () => {
      for (const [mesh, prev] of savedMats) {
        mesh.material = prev
      }
      for (const mat of created) mat.dispose()
      fallbackTex.dispose()
    }
  }

  return () => undefined
}
