/**
 * Clean-room Unity Force-Text YAML 3D scene/prefab and PBR material extractor.
 * Consumes YAML text boundedly (never touches `fs`, never parses C# or shader files)
 * and extracts pure JSON-safe node trees (`UnityScene3dData`) and material params
 * (`UnityPbrMaterialData`) keyed by 32-hex GUIDs for server-side resolution.
 */

export const MAX_UNITY_SCENE_NODES = 512
export const MAX_UNITY_YAML_LINES = 250_000

export interface UnityNodeTransform {
  position?: [number, number, number]
  quaternion?: [number, number, number, number]
  scale?: [number, number, number]
}

export type UnityPrimitiveKind = 'box' | 'sphere' | 'cylinder' | 'plane' | 'capsule' | 'quad'

export interface UnitySceneLight {
  kind: 'directional' | 'omni' | 'spot'
  color: [number, number, number]
  energy: number
  range?: number
  spotAngle?: number
  shadow?: boolean
}

export interface UnitySceneNode {
  name: string
  /** Parent index in `nodes`, or `-1` for root. */
  parent: number
  visible?: false
  transform?: UnityNodeTransform
  primitive?: UnityPrimitiveKind
  meshGuid?: string
  materialGuids?: string[]
  prefabGuid?: string
  light?: UnitySceneLight
}

export interface UnityScene3dData {
  nodes: UnitySceneNode[]
  truncated?: true
}

export interface UnityPbrMaterialData {
  name?: string
  baseColor: [number, number, number, number]
  metallic: number
  roughness: number
  normalScale: number
  emissionEnabled: boolean
  emissionColor: [number, number, number]
  transparent: boolean
  alphaCutoff?: number
  albedoGuid?: string
  normalGuid?: string
  metallicGuid?: string
  aoGuid?: string
  emissionGuid?: string
  heightGuid?: string
  heightScale?: number
  detailAlbedoGuid?: string
  detailNormalGuid?: string
  detailMaskGuid?: string
  detailUvScale?: [number, number]
  detailUvOffset?: [number, number]
  detailNormalScale?: number
  anisotropyGuid?: string
  anisotropy?: number
  sheenGuid?: string
  sheenColor?: [number, number, number]
  sheenRoughness?: number
  transmission?: number
  ior?: number
}

const HEADER_RE = /^--- !u!(\d+)\s+&(-?\d+)/
const INLINE_XY_RE = /\{x:\s*(-?[\d.eE+-]+),\s*y:\s*(-?[\d.eE+-]+)\}/
const INLINE_XYZ_RE = /\{x:\s*(-?[\d.eE+-]+),\s*y:\s*(-?[\d.eE+-]+),\s*z:\s*(-?[\d.eE+-]+)\}/
const INLINE_XYZW_RE = /\{x:\s*(-?[\d.eE+-]+),\s*y:\s*(-?[\d.eE+-]+),\s*z:\s*(-?[\d.eE+-]+),\s*w:\s*(-?[\d.eE+-]+)\}/
const INLINE_RGBA_RE = /\{r:\s*(-?[\d.eE+-]+),\s*g:\s*(-?[\d.eE+-]+),\s*b:\s*(-?[\d.eE+-]+)(?:,\s*a:\s*(-?[\d.eE+-]+))?\}/
const REF_FILEID_RE = /fileID:\s*(-?\d+)/
const REF_GUID_RE = /guid:\s*([0-9a-fA-F]{32})/

const BUILTIN_PRIMITIVES: Readonly<Record<string, UnityPrimitiveKind>> = {
  '10202': 'box',
  '10207': 'sphere',
  '10206': 'cylinder',
  '10209': 'plane',
  '10208': 'capsule',
  '10210': 'quad',
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min))

/** Converts Unity left-handed X-right/Y-up/Z-forward transform to Three.js right-handed space. */
function convertLeftToRightTransform(t: UnityNodeTransform): UnityNodeTransform | undefined {
  const out: UnityNodeTransform = {}
  if (t.position) {
    const [x, y, z] = t.position
    if (x !== 0 || y !== 0 || z !== 0) out.position = [-x, y, z]
  }
  if (t.quaternion) {
    const [x, y, z, w] = t.quaternion
    if (x !== 0 || y !== 0 || z !== 0 || w !== 1) out.quaternion = [x, -y, -z, w]
  }
  if (t.scale) {
    const [x, y, z] = t.scale
    if (x !== 1 || y !== 1 || z !== 1) out.scale = [x, y, z]
  }
  return out.position || out.quaternion || out.scale ? out : undefined
}

export function parseUnityScene3dYaml(text: string, preSplitLines?: string[]): UnityScene3dData | null {
  const lines = preSplitLines ?? text.split(/\r?\n/)
  const limit = Math.min(lines.length, MAX_UNITY_YAML_LINES)
  let truncated = lines.length > limit

  const gameObjects = new Map<string, { name: string; active: boolean }>()
  const transforms = new Map<string, { gameObjectId: string; fatherId: string; raw: UnityNodeTransform }>()
  const meshFilters = new Map<string, { primitive?: UnityPrimitiveKind; meshGuid?: string }>()
  const renderers = new Map<string, string[]>()
  const lights = new Map<string, UnitySceneLight>()
  const prefabs: { name: string; parentTransformId: string; prefabGuid: string; raw: UnityNodeTransform }[] = []

  let curClass = 0
  let curId = ''
  let curKey = ''

  // Temp state per block
  let goName = ''
  let goActive = true
  let tfGoId = ''
  let tfFatherId = '0'
  let tfRaw: UnityNodeTransform = {}
  let mfGoId = ''
  let mfPrim: UnityPrimitiveKind | undefined
  let mfGuid: string | undefined
  let mrGoId = ''
  let mrMats: string[] = []
  let inMrMats = false
  let ltGoId = ''
  let ltType = 2
  let ltColor: [number, number, number] = [1, 1, 1]
  let ltIntensity = 1
  let ltRange = 10
  let ltSpot = 30
  let ltShadow = false
  let pfParentId = '0'
  let pfGuid = ''
  let pfName = 'Prefab'
  let pfRaw: UnityNodeTransform = {}
  let pfModPath = ''

  const flushBlock = () => {
    if (!curClass || !curId) return
    if (curClass === 1) {
      gameObjects.set(curId, { name: goName || `GameObject_${curId}`, active: goActive })
    } else if (curClass === 4 && tfGoId) {
      transforms.set(curId, { gameObjectId: tfGoId, fatherId: tfFatherId || '0', raw: tfRaw })
    } else if (curClass === 33 && mfGoId && (mfPrim || mfGuid)) {
      meshFilters.set(mfGoId, { ...(mfPrim ? { primitive: mfPrim } : {}), ...(mfGuid ? { meshGuid: mfGuid } : {}) })
    } else if ((curClass === 23 || curClass === 137) && mrGoId && mrMats.length) {
      renderers.set(mrGoId, mrMats.slice(0, 8))
    } else if (curClass === 108 && ltGoId) {
      lights.set(ltGoId, {
        kind: ltType === 1 ? 'directional' : ltType === 0 ? 'spot' : 'omni',
        color: ltColor,
        energy: clamp(ltIntensity, 0, 100),
        range: clamp(ltRange, 0.1, 10_000),
        ...(ltType === 0 ? { spotAngle: clamp(ltSpot, 1, 179) } : {}),
        ...(ltShadow ? { shadow: true } : {}),
      })
    } else if (curClass === 1001 && pfGuid) {
      prefabs.push({ name: pfName, parentTransformId: pfParentId || '0', prefabGuid: pfGuid, raw: pfRaw })
    }
  }

  for (let i = 0; i < limit; i++) {
    const rawLine = lines[i]!
    const hdr = HEADER_RE.exec(rawLine)
    if (hdr) {
      flushBlock()
      curClass = Number(hdr[1])
      curId = hdr[2]!
      curKey = ''
      goName = ''
      goActive = true
      tfGoId = ''
      tfFatherId = '0'
      tfRaw = {}
      mfGoId = ''
      mfPrim = undefined
      mfGuid = undefined
      mrGoId = ''
      mrMats = []
      inMrMats = false
      ltGoId = ''
      ltType = 2
      ltColor = [1, 1, 1]
      ltIntensity = 1
      ltRange = 10
      ltSpot = 30
      ltShadow = false
      pfParentId = '0'
      pfGuid = ''
      pfName = 'Prefab'
      pfRaw = {}
      pfModPath = ''
      continue
    }

    if (!curClass) continue
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const colon = trimmed.indexOf(':')
    if (colon > 0 && !trimmed.startsWith('-')) curKey = trimmed.slice(0, colon)

    if (curClass === 1) {
      if (trimmed.startsWith('m_Name:')) goName = trimmed.slice(7).trim().slice(0, 120)
      else if (trimmed.startsWith('m_IsActive:')) goActive = trimmed.slice(11).trim() !== '0'
    } else if (curClass === 4) {
      if (trimmed.startsWith('m_GameObject:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) tfGoId = m[1]!
      } else if (trimmed.startsWith('m_Father:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) tfFatherId = m[1]!
      } else if (trimmed.startsWith('m_LocalPosition:')) {
        const m = INLINE_XYZ_RE.exec(trimmed)
        if (m) tfRaw.position = [Number(m[1]), Number(m[2]), Number(m[3])]
      } else if (trimmed.startsWith('m_LocalRotation:')) {
        const m = INLINE_XYZW_RE.exec(trimmed)
        if (m) tfRaw.quaternion = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
      } else if (trimmed.startsWith('m_LocalScale:')) {
        const m = INLINE_XYZ_RE.exec(trimmed)
        if (m) tfRaw.scale = [Number(m[1]), Number(m[2]), Number(m[3])]
      }
    } else if (curClass === 33) {
      if (trimmed.startsWith('m_GameObject:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) mfGoId = m[1]!
      } else if (trimmed.startsWith('m_Mesh:')) {
        const fid = REF_FILEID_RE.exec(trimmed)?.[1]
        const g = REF_GUID_RE.exec(trimmed)?.[1]?.toLowerCase()
        if (g === '0000000000000000e000000000000000' && fid && BUILTIN_PRIMITIVES[fid]) {
          mfPrim = BUILTIN_PRIMITIVES[fid]
        } else if (g && !/^0+$/.test(g)) {
          mfGuid = g
        }
      }
    } else if (curClass === 23 || curClass === 137) {
      if (trimmed.startsWith('m_GameObject:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) mrGoId = m[1]!
        inMrMats = false
      } else if (trimmed.startsWith('m_Materials:')) {
        inMrMats = true
      } else if (inMrMats && trimmed.startsWith('-')) {
        const g = REF_GUID_RE.exec(trimmed)?.[1]?.toLowerCase()
        if (g && !/^0+$/.test(g)) mrMats.push(g)
      } else if (curKey !== 'm_Materials' && !trimmed.startsWith('-')) {
        inMrMats = false
      }
    } else if (curClass === 108) {
      if (trimmed.startsWith('m_GameObject:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) ltGoId = m[1]!
      } else if (trimmed.startsWith('m_Type:')) ltType = Number(trimmed.slice(7).trim())
      else if (trimmed.startsWith('m_Intensity:')) ltIntensity = Number(trimmed.slice(12).trim())
      else if (trimmed.startsWith('m_Range:')) ltRange = Number(trimmed.slice(8).trim())
      else if (trimmed.startsWith('m_SpotAngle:')) ltSpot = Number(trimmed.slice(12).trim())
      else if (trimmed.startsWith('m_Shadows:')) ltShadow = trimmed.slice(10).trim() !== '0'
      else if (trimmed.startsWith('m_Color:')) {
        const c = INLINE_RGBA_RE.exec(trimmed)
        if (c) ltColor = [clamp(Number(c[1]), 0, 1), clamp(Number(c[2]), 0, 1), clamp(Number(c[3]), 0, 1)]
      }
    } else if (curClass === 1001) {
      if (trimmed.startsWith('m_TransformParent:')) {
        const m = REF_FILEID_RE.exec(trimmed)
        if (m) pfParentId = m[1]!
      } else if (trimmed.startsWith('m_SourcePrefab:')) {
        const g = REF_GUID_RE.exec(trimmed)?.[1]?.toLowerCase()
        if (g && !/^0+$/.test(g)) pfGuid = g
      } else if (trimmed.startsWith('propertyPath:')) {
        pfModPath = trimmed.slice(13).trim()
      } else if (trimmed.startsWith('value:') && pfModPath) {
        const v = trimmed.slice(6).trim()
        if (pfModPath === 'm_Name' && v) pfName = v.slice(0, 120)
        else if (pfModPath.startsWith('m_LocalPosition.')) {
          pfRaw.position ??= [0, 0, 0]
          const axis = pfModPath.slice(-1)
          const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
          const val = Number(v)
          if (Number.isFinite(val)) pfRaw.position[idx] = val
        } else if (pfModPath.startsWith('m_LocalRotation.')) {
          pfRaw.quaternion ??= [0, 0, 0, 1]
          const axis = pfModPath.slice(-1)
          const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : axis === 'z' ? 2 : 3
          const val = Number(v)
          if (Number.isFinite(val)) pfRaw.quaternion[idx] = val
        }
      }
    }
  }
  flushBlock()

  if (transforms.size === 0 && prefabs.length === 0) return null

  const nodes: UnitySceneNode[] = []
  const tfIdToNodeIdx = new Map<string, number>()

  // Topologically emit Transform nodes so parents precede children cleanly
  const emitted = new Set<string>()
  const visiting = new Set<string>()
  const emitTf = (tfId: string) => {
    if (emitted.has(tfId) || visiting.has(tfId) || nodes.length >= MAX_UNITY_SCENE_NODES) return
    const tf = transforms.get(tfId)
    if (!tf) return
    visiting.add(tfId)
    let parentIdx = -1
    if (tf.fatherId && tf.fatherId !== '0' && transforms.has(tf.fatherId)) {
      emitTf(tf.fatherId)
      parentIdx = tfIdToNodeIdx.get(tf.fatherId) ?? -1
    }
    visiting.delete(tfId)
    if (nodes.length >= MAX_UNITY_SCENE_NODES) {
      truncated = true
      return
    }
    const go = gameObjects.get(tf.gameObjectId)
    const mf = meshFilters.get(tf.gameObjectId)
    const mats = renderers.get(tf.gameObjectId)
    const lt = lights.get(tf.gameObjectId)
    const converted = convertLeftToRightTransform(tf.raw)
    const idx = nodes.length
    nodes.push({
      name: go?.name ?? `Node_${idx}`,
      parent: parentIdx,
      ...(go && !go.active ? { visible: false } : {}),
      ...(converted ? { transform: converted } : {}),
      ...(mf?.primitive ? { primitive: mf.primitive } : {}),
      ...(mf?.meshGuid ? { meshGuid: mf.meshGuid } : {}),
      ...(mats?.length ? { materialGuids: mats } : {}),
      ...(lt ? { light: lt } : {}),
    })
    tfIdToNodeIdx.set(tfId, idx)
    emitted.add(tfId)
  }

  for (const tfId of transforms.keys()) {
    if (nodes.length >= MAX_UNITY_SCENE_NODES) {
      truncated = true
      break
    }
    emitTf(tfId)
  }

  for (const pf of prefabs) {
    if (nodes.length >= MAX_UNITY_SCENE_NODES) {
      truncated = true
      break
    }
    const parentIdx = pf.parentTransformId && pf.parentTransformId !== '0' ? (tfIdToNodeIdx.get(pf.parentTransformId) ?? -1) : -1
    const converted = convertLeftToRightTransform(pf.raw)
    nodes.push({
      name: pf.name,
      parent: parentIdx,
      ...(converted ? { transform: converted } : {}),
      prefabGuid: pf.prefabGuid,
    })
  }

  return nodes.length > 0 ? { nodes, ...(truncated ? { truncated: true } : {}) } : null
}

export function parseUnityMaterialYaml(text: string): UnityPbrMaterialData | null {
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, 4000)

  let name: string | undefined
  let baseColor: [number, number, number, number] = [1, 1, 1, 1]
  let metallic = 0
  let smoothness = 0.5
  let normalScale = 1
  let emissionEnabled = false
  let emissionColor: [number, number, number] = [0, 0, 0]
  let transparent = false
  let alphaCutoff: number | undefined
  let albedoGuid: string | undefined
  let normalGuid: string | undefined
  let metallicGuid: string | undefined
  let aoGuid: string | undefined
  let emissionGuid: string | undefined
  let heightGuid: string | undefined
  let heightScale: number | undefined
  let detailAlbedoGuid: string | undefined
  let detailNormalGuid: string | undefined
  let detailMaskGuid: string | undefined
  let detailUvScale: [number, number] | undefined
  let detailUvOffset: [number, number] | undefined
  let detailNormalScale: number | undefined
  let anisotropyGuid: string | undefined
  let anisotropy: number | undefined
  let sheenGuid: string | undefined
  let sheenColor: [number, number, number] | undefined
  let sheenRoughness: number | undefined
  let transmission: number | undefined
  let ior: number | undefined

  let currentSlot = ''

  for (let i = 0; i < limit; i++) {
    const trimmed = lines[i]!.trim()
    if (!name && trimmed.startsWith('m_Name:')) {
      name = trimmed.slice(7).trim().slice(0, 120) || undefined
      continue
    }

    if (trimmed === 'm_Floats:' || trimmed === 'm_Colors:' || trimmed === 'm_Ints:' || trimmed === 'm_TexEnvs:') {
      currentSlot = ''
      continue
    }

    const texSlotMatch = /^-\s*(_[A-Za-z0-9_]+):\s*$/.exec(trimmed)
    if (texSlotMatch) {
      currentSlot = texSlotMatch[1]!
      continue
    }
    if (currentSlot && trimmed.startsWith('m_Texture:')) {
      const g = REF_GUID_RE.exec(trimmed)?.[1]?.toLowerCase()
      if (g && !/^0+$/.test(g)) {
        if (currentSlot === '_BaseMap' || currentSlot === '_MainTex') albedoGuid ??= g
        else if (currentSlot === '_BumpMap') normalGuid ??= g
        else if (currentSlot === '_MetallicGlossMap') metallicGuid ??= g
        else if (currentSlot === '_OcclusionMap') aoGuid ??= g
        else if (currentSlot === '_EmissionMap') {
          emissionGuid ??= g
          emissionEnabled = true
        } else if (currentSlot === '_ParallaxMap') heightGuid ??= g
        else if (currentSlot === '_DetailAlbedoMap') detailAlbedoGuid ??= g
        else if (currentSlot === '_DetailNormalMap') detailNormalGuid ??= g
        else if (currentSlot === '_DetailMask') detailMaskGuid ??= g
        else if (currentSlot === '_AnisotropyMap') anisotropyGuid ??= g
        else if (currentSlot === '_SheenColorMap') sheenGuid ??= g
      }
      continue
    }
    if ((currentSlot === '_DetailAlbedoMap' || currentSlot === '_DetailNormalMap') && trimmed.startsWith('m_Scale:')) {
      const xy = INLINE_XY_RE.exec(trimmed)
      if (xy) {
        const sx = Number(xy[1])
        const sy = Number(xy[2])
        if (Number.isFinite(sx) && Number.isFinite(sy)) {
          const isDefault = Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6
          if (currentSlot === '_DetailAlbedoMap' ? !isDefault || !detailUvScale : !detailUvScale) {
            detailUvScale = [clamp(sx, 0.01, 100), clamp(sy, 0.01, 100)]
          }
        }
      }
      continue
    }
    if ((currentSlot === '_DetailAlbedoMap' || currentSlot === '_DetailNormalMap') && trimmed.startsWith('m_Offset:')) {
      const xy = INLINE_XY_RE.exec(trimmed)
      if (xy) {
        const ox = Number(xy[1])
        const oy = Number(xy[2])
        if (Number.isFinite(ox) && Number.isFinite(oy)) {
          const isDefault = Math.abs(ox) < 1e-6 && Math.abs(oy) < 1e-6
          if (currentSlot === '_DetailAlbedoMap' ? !isDefault || !detailUvOffset : !detailUvOffset) {
            detailUvOffset = [ox, oy]
          }
        }
      }
      continue
    }

    const floatMatch = /^-\s*(_[A-Za-z0-9_]+):\s*(-?[\d.eE+-]+)/.exec(trimmed)
    if (floatMatch) {
      const key = floatMatch[1]!
      const val = Number(floatMatch[2])
      if (Number.isFinite(val)) {
        if (key === '_Metallic') metallic = clamp(val, 0, 1)
        else if (key === '_Smoothness' || key === '_Glossiness') smoothness = clamp(val, 0, 1)
        else if (key === '_BumpScale') normalScale = clamp(val, 0, 8)
        else if (key === '_Surface') transparent = val >= 0.5
        else if (key === '_Cutoff') alphaCutoff = clamp(val, 0, 1)
        else if (key === '_Parallax') heightScale = clamp(val, 0, 0.25)
        else if (key === '_DetailNormalMapScale') detailNormalScale = clamp(val, 0, 4)
        else if (key === '_Anisotropy') anisotropy = clamp(Math.abs(val), 0, 1)
        else if (key === '_SheenRoughness') sheenRoughness = clamp(val, 0, 1)
        else if (key === '_Transmission') transmission = clamp(val, 0, 1)
        else if (key === '_Ior' || key === '_IndexOfRefraction') ior = clamp(val, 1, 2.333)
      }
      continue
    }

    const colorMatch = /^-\s*(_[A-Za-z0-9_]+):\s*(\{.+\})/.exec(trimmed)
    if (colorMatch) {
      const key = colorMatch[1]!
      const c = INLINE_RGBA_RE.exec(colorMatch[2]!)
      if (c) {
        const r = clamp(Number(c[1]), 0, 4)
        const g = clamp(Number(c[2]), 0, 4)
        const b = clamp(Number(c[3]), 0, 4)
        const a = c[4] !== undefined ? clamp(Number(c[4]), 0, 1) : 1
        if (key === '_BaseColor' || key === '_Color') baseColor = [r, g, b, a]
        else if (key === '_EmissionColor') {
          emissionColor = [r, g, b]
          if (r > 0 || g > 0 || b > 0) emissionEnabled = true
        } else if (key === '_SheenColor') {
          if (r > 0 || g > 0 || b > 0) sheenColor = [r, g, b]
        }
      }
    }
  }

  return {
    ...(name ? { name } : {}),
    baseColor,
    metallic,
    roughness: clamp(1 - smoothness, 0.04, 1),
    normalScale,
    emissionEnabled,
    emissionColor,
    transparent,
    ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
    ...(albedoGuid ? { albedoGuid } : {}),
    ...(normalGuid ? { normalGuid } : {}),
    ...(metallicGuid ? { metallicGuid } : {}),
    ...(aoGuid ? { aoGuid } : {}),
    ...(emissionGuid ? { emissionGuid } : {}),
    ...(heightGuid ? { heightGuid } : {}),
    ...(heightScale !== undefined ? { heightScale } : {}),
    ...(detailAlbedoGuid ? { detailAlbedoGuid } : {}),
    ...(detailNormalGuid ? { detailNormalGuid } : {}),
    ...(detailMaskGuid ? { detailMaskGuid } : {}),
    ...(detailUvScale ? { detailUvScale } : {}),
    ...(detailUvOffset ? { detailUvOffset } : {}),
    ...(detailNormalScale !== undefined ? { detailNormalScale } : {}),
    ...(anisotropyGuid ? { anisotropyGuid } : {}),
    ...(anisotropy !== undefined ? { anisotropy } : {}),
    ...(sheenGuid ? { sheenGuid } : {}),
    ...(sheenColor ? { sheenColor } : {}),
    ...(sheenRoughness !== undefined ? { sheenRoughness } : {}),
    ...(transmission !== undefined ? { transmission } : {}),
    ...(ior !== undefined ? { ior } : {}),
  }
}
