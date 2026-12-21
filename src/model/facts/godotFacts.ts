/**
 * Facts Block formatter for Godot scenes, resources, materials, shaders, and import records.
 * Pure module using shared `cleanFactText`.
 */
import { cleanFactText, factCount, factFinite, formatFactNum, isRawRecord, type RawRecord } from './sanitize'
import type { FactsRow } from './types'

export interface GodotFacts {
  title: 'Godot scene' | 'Godot resource' | 'Godot material' | 'Godot shader' | 'Godot import record'
  rows: FactsRow[]
  nodeTypes: string[]
  subList?: { heading: string; items: FactsRow[] }
  warnings: string[]
}

const MAX_TYPES = 8
const MAX_SUB_ITEMS = 32
const MAX_SCENE3D_NODES = 512
const MAX_SCENE3D_MATERIALS = 64
const TSCN_EXT = /\.(tscn|escn)$/i
const text = (v: unknown) => cleanFactText(v)

function rgbHex(v: unknown): { hex: string; label: string } | null {
  if (!Array.isArray(v) || v.length < 3) return null
  const nums = v.slice(0, 4).map(factFinite)
  if (nums.some((n) => n === null)) return null
  const toByte = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255)
  const [r, g, b] = [toByte(nums[0]!), toByte(nums[1]!), toByte(nums[2]!)]
  const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
  const a = nums.length >= 4 && nums[3]! < 0.999 ? ` (alpha ${Math.round(Math.min(1, Math.max(0, nums[3]!)) * 100)}%)` : ''
  return { hex, label: `${hex}${a}` }
}

function texLabel(v: unknown): string | null {
  if (!isRawRecord(v)) return null
  if (v.kind === 'ext') return text(v.path) ?? 'external texture'
  if (v.kind === 'procedural' && isRawRecord(v.texture)) return `procedural (${text(v.texture.kind) ?? 'texture'})`
  return null
}

function nodeTypesOf(v: unknown): string[] {
  if (!isRawRecord(v)) return []
  const out: { type: string; n: number }[] = []
  let seen = 0
  for (const key of Object.keys(v)) {
    if (++seen > 600) break
    const n = factCount(v[key])
    const type = text(key)
    if (n && type) out.push({ type, n })
  }
  return out
    .sort((a, b) => b.n - a.n || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .slice(0, MAX_TYPES)
    .map((t) => `${t.type} x ${formatFactNum(t.n)}`)
}

function formatParamValue(p: RawRecord): { value: string; swatch?: string } {
  const kind = text(p.kind) ?? 'value'
  if (kind === 'color') {
    const c = rgbHex(p.value)
    if (c) return { value: c.label, swatch: c.hex }
  }
  if (kind === 'bool' && typeof p.value === 'boolean') return { value: p.value ? 'true' : 'false' }
  if (kind === 'number') {
    const n = factFinite(p.value)
    if (n !== null) return { value: Number(n.toFixed(4)).toString() }
  }
  if ((kind === 'vec2' || kind === 'vec3' || kind === 'vec4') && Array.isArray(p.value)) {
    const parts = p.value.slice(0, 4).map((x) => {
      const n = factFinite(x)
      return n !== null ? Number(n.toFixed(3)).toString() : '0'
    })
    return { value: `${kind}(${parts.join(', ')})` }
  }
  if (kind === 'texture' || kind === 'procedural-texture') {
    return { value: texLabel(p.tex) ?? kind }
  }
  return { value: kind }
}

function materialRows(mat: RawRecord, rows: FactsRow[], warnings: string[]): GodotFacts['subList'] | undefined {
  const mt = text(mat.materialType)
  if (!mt) return undefined

  if (mt === 'StandardMaterial3D' || mt === 'ORMMaterial3D') {
    const albedo = rgbHex(mat.albedoColor)
    if (albedo) rows.push({ label: 'Albedo', value: albedo.label, swatch: albedo.hex })
    const metallic = factFinite(mat.metallic)
    if (metallic !== null) rows.push({ label: 'Metallic', value: Number(metallic.toFixed(3)).toString() })
    const roughness = factFinite(mat.roughness)
    if (roughness !== null) rows.push({ label: 'Roughness', value: Number(roughness.toFixed(3)).toString() })
    if (mat.emissionEnabled === true) {
      const em = rgbHex(mat.emissionColor)
      const energy = factFinite(mat.emissionEnergy) ?? 1
      if (em) rows.push({ label: 'Emission', value: `${em.label} x ${Number(energy.toFixed(2))}`, swatch: em.hex })
    }
    const shading = text(mat.shadingMode)
    if (shading && shading !== 'per-pixel') rows.push({ label: 'Shading', value: shading })
    const transparency = text(mat.transparency)
    if (transparency && transparency !== 'disabled') rows.push({ label: 'Transparency', value: transparency })
    const cull = text(mat.cullMode)
    if (cull && cull !== 'back') rows.push({ label: 'Cull mode', value: cull })
    const filter = text(mat.textureFilter)
    if (filter && filter !== 'linear-mipmap') rows.push({ label: 'Texture filter', value: filter })

    const slotDefs: readonly [string, string][] = [
      ['Albedo', 'albedoTexture'],
      ['ORM', 'ormTexture'],
      ['Metallic', 'metallicTexture'],
      ['Roughness', 'roughnessTexture'],
      ['Normal', 'normalTexture'],
      ['Emission', 'emissionTexture'],
      ['AO', 'aoTexture'],
      ['Clearcoat', 'clearcoatTexture'],
      ['Height', 'heightTexture'],
      ['Refraction', 'refractionTexture'],
      ['Anisotropy', 'anisotropyTexture'],
      ['Detail albedo', 'detailAlbedoTexture'],
      ['Detail mask', 'detailMaskTexture'],
      ['Detail normal', 'detailNormalTexture'],
    ]
    const items: FactsRow[] = []
    for (const [label, key] of slotDefs) {
      const tl = texLabel(mat[key])
      if (tl) items.push({ label, value: tl })
    }
    if (Array.isArray(mat.unsupportedFeatures) && mat.unsupportedFeatures.length) {
      const feats = mat.unsupportedFeatures.map(text).filter((s): s is string => s !== null).slice(0, 6)
      if (feats.length) warnings.push(`Approximated in browser preview: ${feats.join(', ')}.`)
    }
    return items.length ? { heading: 'Texture slots', items } : undefined
  }

  if (mt === 'CanvasItemMaterial') {
    const blend = text(mat.blendMode)
    if (blend) rows.push({ label: 'Blend mode', value: blend })
    const light = text(mat.lightMode)
    if (light) rows.push({ label: 'Light mode', value: light })
    return undefined
  }

  if (mt === 'ProceduralSkyMaterial' || mt === 'PanoramaSkyMaterial' || mt === 'PhysicalSkyMaterial') {
    const top = rgbHex(mat.skyTopColor)
    if (top) rows.push({ label: 'Sky top', value: top.label, swatch: top.hex })
    const horizon = rgbHex(mat.skyHorizonColor)
    if (horizon) rows.push({ label: 'Sky horizon', value: horizon.label, swatch: horizon.hex })
    const pano = texLabel(mat.panoramaTexture)
    if (pano) rows.push({ label: 'Panorama', value: pano })
    return undefined
  }

  if (mt === 'ShaderMaterial') {
    if (isRawRecord(mat.shaderExt) && text(mat.shaderExt.path)) {
      rows.push({ label: 'Shader', value: text(mat.shaderExt.path)! })
    } else if (mat.hasEmbeddedShader === true) {
      rows.push({ label: 'Shader', value: 'Embedded Shader sub-resource' })
    }
    const reason = text(mat.unsupportedReason)
    if (reason) warnings.push(reason)
    if (Array.isArray(mat.params) && mat.params.length) {
      const items = mat.params
        .slice(0, MAX_SUB_ITEMS)
        .filter(isRawRecord)
        .map((p) => {
          const name = text(p.name)
          if (!name) return null
          return { label: name, ...formatParamValue(p) }
        })
        .filter((x): x is FactsRow => x !== null)
      if (items.length) return { heading: 'Shader parameters', items }
    }
    return undefined
  }

  const reason = text(mat.reason)
  if (reason) warnings.push(reason)
  return undefined
}

function scene3dFacts(scene3d: RawRecord, rows: FactsRow[], warnings: string[], alreadyTruncated: boolean): void {
  if (!Array.isArray(scene3d.nodes)) return
  let meshes = 0
  let subScenes = 0
  let lights = 0
  let sprites = 0
  let labels = 0
  let colliders = 0
  let instances = 0
  for (const rawNode of scene3d.nodes.slice(0, MAX_SCENE3D_NODES)) {
    if (!isRawRecord(rawNode)) continue
    if (rawNode.collider === true) {
      colliders++
    } else if (
      (isRawRecord(rawNode.primitive) && typeof rawNode.primitive.kind === 'string') ||
      (isRawRecord(rawNode.meshExt) && typeof rawNode.meshExt.path === 'string')
    ) {
      meshes++
    } else if (isRawRecord(rawNode.instance) && typeof rawNode.instance.path === 'string') {
      if (TSCN_EXT.test(rawNode.instance.path)) subScenes++
      else meshes++
    }
    if (isRawRecord(rawNode.sprite3d)) sprites++
    if (isRawRecord(rawNode.label3d)) labels++
    if (Array.isArray(rawNode.instances)) instances += rawNode.instances.length
    if (isRawRecord(rawNode.light) && typeof rawNode.light.kind === 'string') lights++
  }
  let inlineMaterials = 0
  if (isRawRecord(scene3d.subMaterials)) {
    for (const key of Object.keys(scene3d.subMaterials).slice(0, MAX_SCENE3D_MATERIALS)) {
      if (isRawRecord(scene3d.subMaterials[key])) inlineMaterials++
    }
  }
  const parts: string[] = []
  if (meshes > 0) parts.push(`${formatFactNum(meshes)} ${meshes === 1 ? 'mesh' : 'meshes'}`)
  if (instances > 0) parts.push(`${formatFactNum(instances)} ${instances === 1 ? 'instance' : 'instances'}`)
  if (sprites > 0) parts.push(`${formatFactNum(sprites)} ${sprites === 1 ? 'sprite' : 'sprites'}`)
  if (labels > 0) parts.push(`${formatFactNum(labels)} ${labels === 1 ? 'label' : 'labels'}`)
  if (subScenes > 0) parts.push(`${formatFactNum(subScenes)} instanced ${subScenes === 1 ? 'scene' : 'scenes'}`)
  if (lights > 0) parts.push(`${formatFactNum(lights)} ${lights === 1 ? 'light' : 'lights'}`)
  if (colliders > 0) parts.push(`${formatFactNum(colliders)} ${colliders === 1 ? 'collider' : 'colliders'}`)
  if (inlineMaterials > 0) parts.push(`${formatFactNum(inlineMaterials)} inline ${inlineMaterials === 1 ? 'material' : 'materials'}`)
  if (parts.length) rows.push({ label: '3D composition', value: parts.join(' · ') })
  if (scene3d.truncated === true && !alreadyTruncated) {
    warnings.push('3D scene preview was capped at the node or material limit.')
  }
}

function scene2dFacts(scene2d: RawRecord, rows: FactsRow[], warnings: string[], alreadyTruncated: boolean): void {
  if (!Array.isArray(scene2d.nodes)) return
  let sprites = 0
  let controls = 0
  let tiles = 0
  let shapes = 0
  let colliders = 0
  let subScenes = 0
  for (const rawNode of scene2d.nodes.slice(0, MAX_SCENE3D_NODES)) {
    if (!isRawRecord(rawNode)) continue
    if (isRawRecord(rawNode.sprite)) sprites++
    if (isRawRecord(rawNode.control)) controls++
    if (isRawRecord(rawNode.tileMap) && Array.isArray(rawNode.tileMap.cells)) tiles += rawNode.tileMap.cells.length
    if (isRawRecord(rawNode.polygon) || isRawRecord(rawNode.line)) shapes++
    if (isRawRecord(rawNode.collider)) colliders++
    if (isRawRecord(rawNode.instance) && typeof rawNode.instance.path === 'string' && TSCN_EXT.test(rawNode.instance.path)) subScenes++
  }
  const parts: string[] = []
  if (sprites > 0) parts.push(`${formatFactNum(sprites)} ${sprites === 1 ? 'sprite' : 'sprites'}`)
  if (controls > 0) parts.push(`${formatFactNum(controls)} ${controls === 1 ? 'control' : 'controls'}`)
  if (tiles > 0) parts.push(`${formatFactNum(tiles)} ${tiles === 1 ? 'tile' : 'tiles'}`)
  if (shapes > 0) parts.push(`${formatFactNum(shapes)} ${shapes === 1 ? 'shape' : 'shapes'}`)
  if (colliders > 0) parts.push(`${formatFactNum(colliders)} ${colliders === 1 ? 'collider' : 'colliders'}`)
  if (subScenes > 0) parts.push(`${formatFactNum(subScenes)} instanced ${subScenes === 1 ? 'scene' : 'scenes'}`)
  if (parts.length) {
    rows.push({ label: scene2d.sceneKind === 'ui' ? 'UI layout' : '2D composition', value: parts.join(' · ') })
  }
  if (scene2d.truncated === true && !alreadyTruncated) {
    warnings.push('2D scene preview was capped at the node limit.')
  }
}

function godotDataFacts(d: RawRecord): GodotFacts | null {
  if (d.kind !== 'scene' && d.kind !== 'resource') return null
  const scene = d.kind === 'scene'
  const mat = isRawRecord(d.material) ? d.material : null
  const rows: FactsRow[] = []
  const warnings: string[] = []
  const rootType = text(d.rootType)
  if (scene) {
    if (d.rootInstancesScene === true) rows.push({ label: 'Root', value: 'Inherited scene' })
    else if (rootType) rows.push({ label: 'Root node type', value: rootType })
    const nodes = factCount(d.nodeCount)
    if (nodes !== null) rows.push({ label: 'Nodes', value: formatFactNum(nodes) })
    if (isRawRecord(d.scene3d)) scene3dFacts(d.scene3d, rows, warnings, d.truncated === true)
    if (isRawRecord(d.scene2d)) scene2dFacts(d.scene2d, rows, warnings, d.truncated === true)
  }
  const resourceType = text(d.resourceType)
  if (resourceType) rows.push({ label: 'Resource type', value: resourceType })
  const uid = text(d.uid)
  if (uid) rows.push({ label: 'Godot uid', value: uid })
  const format = factCount(d.format)
  if (format !== null) rows.push({ label: 'File format', value: String(format) })
  const subList = mat ? materialRows(mat, rows, warnings) : undefined
  const skipped = factCount(d.embeddedCodeSkipped)
  if (skipped) rows.push({ label: 'Embedded scripts or shaders skipped', value: `${formatFactNum(skipped)} (never read or shown)` })
  if (Array.isArray(d.mapNodes) && d.mapNodes.length) rows.push({ label: 'Map nodes', value: formatFactNum(Math.min(d.mapNodes.length, 100000)) })
  if (d.truncated === true) warnings.push('Some long lists or text were shortened.')
  const rejected = factCount(d.rejectedReferences)
  if (rejected) warnings.push(`${formatFactNum(rejected)} ${rejected === 1 ? 'reference was' : 'references were'} not kept: the name has hidden or unsafe characters.`)
  if (isRawRecord(d.diagnostics)) {
    if (d.diagnostics.hasProjectRoot === false) {
      warnings.push('No project.godot found above this file; res:// references cannot be resolved.')
    }
    const unres = factCount(d.diagnostics.unresolvedCount)
    if (unres && unres > 0) {
      const sample = Array.isArray(d.diagnostics.unresolvedRefs)
        ? d.diagnostics.unresolvedRefs.map(text).filter((s): s is string => s !== null).slice(0, 4)
        : []
      warnings.push(
        `${formatFactNum(unres)} unresolved external ${unres === 1 ? 'reference' : 'references'}${sample.length ? `: ${sample.join(', ')}` : '.'}`,
      )
    }
  }
  return {
    title: scene ? 'Godot scene' : mat ? 'Godot material' : 'Godot resource',
    rows,
    nodeTypes: scene ? nodeTypesOf(d.nodeTypes) : [],
    ...(subList ? { subList } : {}),
    warnings,
  }
}

function godotShaderFacts(d: RawRecord): GodotFacts | null {
  const rows: FactsRow[] = []
  const warnings: string[] = []
  if (d.isInclude === true) {
    rows.push({ label: 'Kind', value: 'Shader include (.gdshaderinc)' })
  } else {
    const st = text(d.shaderType)
    if (st) rows.push({ label: 'Shader type', value: st })
  }
  if (Array.isArray(d.renderModes) && d.renderModes.length) {
    const modes = d.renderModes.map(text).filter((s): s is string => s !== null).slice(0, 16)
    if (modes.length) rows.push({ label: 'Render modes', value: modes.join(', ') })
  }
  if (d.usesTime === true) rows.push({ label: 'Animated', value: 'Uses TIME' })
  const compat = text(d.compatibility)
  if (compat) rows.push({ label: 'Preview support', value: compat })
  if (Array.isArray(d.compatibilityNotes)) {
    for (const note of d.compatibilityNotes.slice(0, 8)) {
      const t = text(note)
      if (t) warnings.push(t)
    }
  }
  if (d.truncated === true) warnings.push('Some long lists or text were shortened.')

  let subList: GodotFacts['subList']
  if (Array.isArray(d.uniforms) && d.uniforms.length) {
    const items = d.uniforms
      .slice(0, MAX_SUB_ITEMS)
      .filter(isRawRecord)
      .map((u) => {
        const name = text(u.name)
        const type = text(u.type)
        if (!name || !type) return null
        const hints = Array.isArray(u.hints) ? u.hints.map(text).filter((s): s is string => s !== null).slice(0, 4) : []
        const val = hints.length ? `${type} (${hints.join(', ')})` : type
        const c = hints.includes('source_color') ? rgbHex(u.defaultValue) : null
        return { label: name, value: val, ...(c ? { swatch: c.hex } : {}) }
      })
      .filter((x): x is FactsRow => x !== null)
    if (items.length) subList = { heading: 'Uniforms', items }
  }
  if (!rows.length && !subList) return null
  return { title: 'Godot shader', rows, nodeTypes: [], ...(subList ? { subList } : {}), warnings }
}

function sidecarFacts(d: RawRecord): GodotFacts | null {
  if (d.kind !== 'import') return null
  const rows: FactsRow[] = []
  const warnings: string[] = []
  for (const [label, key] of [['Importer', 'importer'], ['Type', 'type'], ['Godot uid', 'uid'], ['Source', 'sourceFile']] as const) {
    const v = text(d[key])
    if (v) rows.push({ label, value: v })
  }
  if (d.hasProjectRoot === false || d.missingProjectRoot === true) warnings.push('No project.godot found above this .import sidecar.')
  if (d.missingSourceFile === true) warnings.push('Import record has no source_file entry.')
  if (d.truncated === true) warnings.push('Some long text was shortened.')
  if (!rows.length) return null
  return { title: 'Godot import record', rows, nodeTypes: [], warnings }
}

/** The card for one analyzer's stored result, or null to show it as data. */
export function godotFacts(analyzer: string, data: unknown): GodotFacts | null {
  if (!isRawRecord(data)) return null
  if (analyzer === 'godot') return godotDataFacts(data)
  if (analyzer === 'godot-shader') return godotShaderFacts(data)
  if (analyzer === 'godot-sidecar') return sidecarFacts(data)
  return null
}
