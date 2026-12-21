import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { godotFacts } from '@/model/facts'
import { extractGodotMaterial, materialExternalTextures } from '@/engine/godot/material'
import { parseGodotText } from '@/engine/godot/parse'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

const SECRET = 'GG_SECRET_GDSCRIPT_MARKER_7c2d'

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    return new TextEncoder().encode(files[p])
  })
  const access = {
    readBytes,
    openRead: vi.fn(),
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, readBytes, docOf, ids }
}

const STANDARD_MAT = `[gd_resource type="StandardMaterial3D" load_steps=4 format=3 uid="uid://matstd1"]

[ext_resource type="Texture2D" uid="uid://texalb" path="res://textures/brick_albedo.png" id="1_alb"]
[ext_resource type="Texture2D" path="res://textures/brick_normal.png" id="2_nrm"]
[ext_resource type="Texture2D" path="res://textures/brick_rough.png" id="3_rgh"]

[resource]
transparency = 2
alpha_scissor_threshold = 0.45
cull_mode = 2
albedo_color = Color(0.8, 0.4, 0.2, 1)
albedo_texture = ExtResource("1_alb")
metallic = 0.25
roughness = 0.75
roughness_texture = ExtResource("3_rgh")
roughness_texture_channel = 0
normal_enabled = true
normal_scale = 1.5
normal_texture = ExtResource("2_nrm")
emission_enabled = true
emission = Color(1, 0.5, 0, 1)
emission_energy_multiplier = 2.0
uv1_scale = Vector3(2, 2, 1)
uv1_triplanar = true
texture_filter = 0
`

const ORM_MAT = `[gd_resource type="ORMMaterial3D" load_steps=2 format=3 uid="uid://matorm1"]

[ext_resource type="Texture2D" path="res://textures/metal_orm.png" id="1_orm"]

[resource]
albedo_color = Color(0.9, 0.9, 0.95, 1)
orm_texture = ExtResource("1_orm")
`

const SHADER_MAT_EMBEDDED = `[gd_resource type="ShaderMaterial" load_steps=4 format=3 uid="uid://matsh1"]

[ext_resource type="Texture2D" path="res://textures/noise.png" id="1_tex"]

[sub_resource type="Shader" id="Shader_1"]
code = "shader_type spatial;
uniform vec4 tint : source_color = vec4(1.0);
void fragment() { ALBEDO = tint.rgb; }
"

[sub_resource type="Gradient" id="Grad_1"]
offsets = PackedFloat32Array(0, 1)
colors = PackedColorArray(0, 0, 0, 1, 1, 0.5, 0, 1)

[sub_resource type="GradientTexture1D" id="GradTex_1"]
gradient = SubResource("Grad_1")
width = 128

[resource]
render_priority = 1
shader = SubResource("Shader_1")
shader_parameter/tint = Color(0.2, 0.6, 1.0, 1.0)
shader_parameter/speed = 1.5
shader_parameter/enabled = true
shader_parameter/offset = Vector2(0.5, -0.25)
shader_parameter/mask_tex = ExtResource("1_tex")
shader_parameter/ramp_tex = SubResource("GradTex_1")
`

describe('extractGodotMaterial', () => {
  it('extracts StandardMaterial3D properties, channels, and unsupported feature notes', () => {
    const doc = parseGodotText(STANDARD_MAT)
    const mat = extractGodotMaterial(doc)
    expect(mat).not.toBeNull()
    expect(mat?.materialType).toBe('StandardMaterial3D')
    if (mat?.materialType !== 'StandardMaterial3D') return
    expect(mat.albedoColor).toEqual([0.8, 0.4, 0.2, 1])
    expect(mat.metallic).toBe(0.25)
    expect(mat.roughness).toBe(0.75)
    expect(mat.roughnessTextureChannel).toBe(0)
    expect(mat.transparency).toBe('alpha-scissor')
    expect(mat.alphaScissorThreshold).toBe(0.45)
    expect(mat.cullMode).toBe('disabled')
    expect(mat.normalEnabled).toBe(true)
    expect(mat.normalScale).toBe(1.5)
    expect(mat.emissionEnabled).toBe(true)
    expect(mat.emissionEnergy).toBe(2.0)
    expect(mat.textureFilter).toBe('nearest')
    expect(mat.uv1Scale).toEqual([2, 2, 1])
    expect(mat.unsupportedFeatures).toContain('triplanar UV projection')
    expect(mat.previewSupport).toBe('partial')
    expect(materialExternalTextures(mat).map((t) => t.slot)).toEqual(['albedo', 'roughness', 'normal'])
  })

  it('extracts ORMMaterial3D with orm_texture', () => {
    const mat = extractGodotMaterial(parseGodotText(ORM_MAT))
    expect(mat?.materialType).toBe('ORMMaterial3D')
    if (mat?.materialType !== 'ORMMaterial3D') return
    expect(mat.ormTexture).toEqual({ kind: 'ext', id: '1_orm', path: 'res://textures/metal_orm.png' })
    expect(mat.aoEnabled).toBe(true)
    expect(mat.previewSupport).toBe('full')
  })

  it('extracts ShaderMaterial params and procedural textures; skips embedded code unless opted in', () => {
    const defaultDoc = parseGodotText(SHADER_MAT_EMBEDDED)
    expect(defaultDoc.subResources[0]?.shaderCode).toBeUndefined()
    expect(defaultDoc.subResources[0]?.skippedCode).toBe(true)

    const optInDoc = parseGodotText(SHADER_MAT_EMBEDDED, { keepEmbeddedShader: true })
    expect(optInDoc.subResources[0]?.shaderCode).toContain('shader_type spatial;')

    const mat = extractGodotMaterial(defaultDoc)
    expect(mat?.materialType).toBe('ShaderMaterial')
    if (mat?.materialType !== 'ShaderMaterial') return
    expect(mat.hasEmbeddedShader).toBe(true)
    expect(mat.shaderSubId).toBe('Shader_1')
    expect(mat.renderPriority).toBe(1)
    expect(mat.params).toHaveLength(6)
    expect(mat.params.find((p) => p.name === 'tint')).toEqual({ name: 'tint', kind: 'color', value: [0.2, 0.6, 1, 1] })
    expect(mat.params.find((p) => p.name === 'speed')).toEqual({ name: 'speed', kind: 'number', value: 1.5 })
    expect(mat.params.find((p) => p.name === 'enabled')).toEqual({ name: 'enabled', kind: 'bool', value: true })
    expect(mat.params.find((p) => p.name === 'offset')).toEqual({ name: 'offset', kind: 'vec2', value: [0.5, -0.25] })
    expect(mat.params.find((p) => p.name === 'ramp_tex')?.kind).toBe('procedural-texture')
  })

  it('never leaks GDScript script/source even when keepEmbeddedShader is enabled', () => {
    const hostile = `[gd_resource type="ShaderMaterial" format=3]
[sub_resource type="GDScript" id="S1"]
script/source = "extends Node\\n# ${SECRET}\\n"
[resource]
`
    const doc = parseGodotText(hostile, { keepEmbeddedShader: true })
    expect(JSON.stringify(doc)).not.toContain(SECRET)
    expect(doc.embeddedCodeSkipped).toBe(1)
  })

  it('handles CanvasItemMaterial, ProceduralSkyMaterial, and VisualShader', () => {
    const canvas = extractGodotMaterial(parseGodotText('[gd_resource type="CanvasItemMaterial" format=3]\n[resource]\nblend_mode = 1\nlight_mode = 1\n'))
    expect(canvas).toMatchObject({ materialType: 'CanvasItemMaterial', blendMode: 'add', lightMode: 'unshaded', previewSupport: 'full' })

    const sky = extractGodotMaterial(parseGodotText('[gd_resource type="ProceduralSkyMaterial" format=3]\n[resource]\nsky_top_color = Color(0.1, 0.2, 0.6, 1)\n'))
    expect(sky).toMatchObject({ materialType: 'ProceduralSkyMaterial', skyTopColor: [0.1, 0.2, 0.6], previewSupport: 'full' })

    const skyWrap = extractGodotMaterial(
      parseGodotText(
        '[gd_resource type="Sky" format=3]\n[ext_resource type="Texture2D" path="./sky.exr" id="1_exr"]\n[sub_resource type="PanoramaSkyMaterial" id="1_pano"]\npanorama = ExtResource("1_exr")\nenergy_multiplier = 1.25\n[resource]\nsky_material = SubResource("1_pano")\n',
      ),
    )
    expect(skyWrap).toMatchObject({
      materialType: 'PanoramaSkyMaterial',
      previewSupport: 'full',
      energyMultiplier: 1.25,
      panoramaTexture: { kind: 'ext', id: '1_exr', path: './sky.exr' },
    })

    const vs = extractGodotMaterial(parseGodotText('[gd_resource type="VisualShader" format=3]\n[resource]\n'))
    expect(vs).toMatchObject({ materialType: 'VisualShader', previewSupport: 'unsupported' })
  })
})

describe('godotAnalyzer material integration & facts card', () => {
  it('analyzes .material files, emits typed references, derived material tags, and missing-texture tag', async () => {
    const { access, docOf } = fakeAccess({
      'project.godot': 'config_version=5\n',
      'materials/brick.material': STANDARD_MAT,
      'textures/brick_albedo.png': 'png',
      // brick_normal.png and brick_rough.png intentionally missing
    })
    const res = await godotAnalyzer.analyze({ file: docOf('materials/brick.material'), access })
    expect(res.tags).toEqual(
      expect.arrayContaining(['godot', 'godot-resource', 'material', 'godot-material', 'material:pbr', 'material:alpha-mask', 'material:double-sided', 'material:missing-textures']),
    )
    expect(res.references?.every((r) => r.kind === 'texture')).toBe(true)

    const facts = godotFacts('godot', res.metadata)
    expect(facts?.title).toBe('Godot material')
    expect(facts?.rows.find((r) => r.label === 'Albedo')?.swatch).toBe('#cc6633')
    expect(facts?.subList?.heading).toBe('Texture slots')
    expect(facts?.subList?.items.map((i) => i.label)).toEqual(['Albedo', 'Roughness', 'Normal'])
  })

  it('extracts refraction, anisotropy, heightmap, and detail map lobes without flagging them unsupported', () => {
    const ADV_MAT = `[gd_resource type="StandardMaterial3D" load_steps=6 format=3]

[ext_resource type="Texture2D" path="res://tex/height.png" id="1_h"]
[ext_resource type="Texture2D" path="res://tex/refract.png" id="2_r"]
[ext_resource type="Texture2D" path="res://tex/aniso.png" id="3_a"]
[ext_resource type="Texture2D" path="res://tex/detail_albedo.png" id="4_da"]
[ext_resource type="Texture2D" path="res://tex/detail_normal.png" id="5_dn"]

[resource]
albedo_color = Color(1, 1, 1, 0.3)
refraction_enabled = true
refraction_scale = 0.05
refraction_texture = ExtResource("2_r")
anisotropy_enabled = true
anisotropy = -0.7
anisotropy_flowmap = ExtResource("3_a")
heightmap_enabled = true
heightmap_scale = 4.0
heightmap_texture = ExtResource("1_h")
detail_enabled = true
detail_uv_layer = 1
detail_blend_mode = 3
detail_albedo = ExtResource("4_da")
detail_normal = ExtResource("5_dn")
uv2_scale = Vector3(6, 6, 1)
uv2_offset = Vector3(0.2, 0.1, 0)
`
    const mat = extractGodotMaterial(parseGodotText(ADV_MAT))
    expect(mat?.materialType).toBe('StandardMaterial3D')
    if (mat?.materialType !== 'StandardMaterial3D') return
    expect(mat.unsupportedFeatures).toEqual([])
    expect(mat.previewSupport).toBe('full')
    expect(mat.transmissionEnabled).toBe(true)
    expect(mat.transmission).toBeCloseTo(0.7, 4)
    expect(mat.ior).toBeCloseTo(1.5, 4)
    expect(mat.anisotropyEnabled).toBe(true)
    expect(mat.anisotropy).toBeCloseTo(0.7, 4)
    expect(mat.heightEnabled).toBe(true)
    expect(mat.heightScale).toBeCloseTo(0.06, 4)
    expect(mat.detailEnabled).toBe(true)
    expect(mat.detailBlendMode).toBe('mul')
    expect(mat.detailUvScale).toEqual([6, 6])
    expect(mat.detailUvOffset).toEqual([0.2, 0.1])
    expect(materialExternalTextures(mat).map((t) => t.slot)).toEqual([
      'height',
      'transmission',
      'anisotropy',
      'detailAlbedo',
      'detailNormal',
    ])
  })

  it('regression: respects detail_uv_layer default (UV1) without fabricating 4x uv2_scale, and shows Detail mask in facts', () => {
    const texUv1 = `[gd_resource type="StandardMaterial3D" format=3]
[ext_resource type="Texture2D" path="res://tex/detail_mask.png" id="1_dm"]
[resource]
detail_enabled = true
detail_mask = ExtResource("1_dm")
uv1_scale = Vector3(2, 2, 1)
`
    const m1 = extractGodotMaterial(parseGodotText(texUv1))
    expect(m1?.materialType).toBe('StandardMaterial3D')
    if (m1?.materialType !== 'StandardMaterial3D') return
    expect(m1.detailUvScale).toEqual([2, 2])

    const texUv2 = `[gd_resource type="StandardMaterial3D" format=3]
[resource]
detail_enabled = true
detail_uv_layer = 1
uv1_scale = Vector3(2, 2, 1)
`
    const m2 = extractGodotMaterial(parseGodotText(texUv2))
    expect(m2?.materialType).toBe('StandardMaterial3D')
    if (m2?.materialType !== 'StandardMaterial3D') return
    expect(m2.detailUvScale).toEqual([1, 1])

    const facts = godotFacts('godot', { kind: 'resource', material: m1 })
    expect(facts?.subList?.items.some((i) => i.label === 'Detail mask')).toBe(true)
  })
})
