import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { extractGodotMaterial } from '@/engine/godot/material'
import { parseGodotText } from '@/engine/godot/parse'
import { parseGodotShader } from '@/engine/godot/shaderParse'
import { fileKind } from '@/lib/fileKind'
import { getPreviewSource } from '@/preview'
import { godotMaterialSource } from '@/preview/godotMaterial'
import { godotShaderFileSource, godotShaderMaterialSource } from '@/preview/godotShader'
import { isModelSource, isPosterable } from '@/preview/poster'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'
import type { Payload } from 'payload'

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
  return { access, docOf, ids }
}

/** Minimal in-memory Payload mock for preview source unit tests (no SQLite needed). */
function mockPayload(opts: {
  files: Record<string, { id: number; name: string; relPath: string; ext: string; class: string; status: string }>
  metadata: Record<string, Record<string, Record<string, unknown>>>
  refs?: Record<string, { id: number; kind: string; targetPath: string; targetFileId: number }[]>
}): Payload {
  const byId = new Map(Object.values(opts.files).map((f) => [String(f.id), f]))
  return {
    find: async (args: { collection: string; where?: Record<string, unknown> }) => {
      if (args.collection === 'files') {
        const w = args.where ?? {}
        if (w.id && typeof w.id === 'object') {
          const idCond = w.id as { equals?: unknown; in?: unknown[] }
          if (idCond.equals !== undefined) {
            const doc = byId.get(String(idCond.equals))
            return { docs: doc ? [doc] : [] }
          }
          if (Array.isArray(idCond.in)) {
            return { docs: idCond.in.map((x) => byId.get(String(x))).filter(Boolean) }
          }
        }
        return { docs: Object.values(opts.files) }
      }
      if (args.collection === 'file-metadata') {
        const and = (args.where?.and as Record<string, { equals?: string }>[] | undefined) ?? []
        const fid = and.find((c) => 'fileRecordId' in c)?.fileRecordId?.equals
        const analyzer = and.find((c) => 'analyzer' in c)?.analyzer?.equals
        const data = fid && analyzer ? opts.metadata[fid]?.[analyzer] : undefined
        return { docs: data ? [{ analyzer, data, error: null }] : [] }
      }
      if (args.collection === 'file-references') {
        const w = args.where ?? {}
        const srcEq = (w.sourceFileId as { equals?: string } | undefined)?.equals
        const rows = srcEq ? (opts.refs?.[String(srcEq)] ?? []) : []
        return {
          docs: rows.map((r) => ({
            id: r.id,
            sourceFileId: srcEq,
            kind: r.kind,
            targetPath: r.targetPath,
            targetFileId: String(r.targetFileId),
            targetKey: null,
            resolvedVia: 'path',
            ambiguous: false,
          })),
        }
      }
      return { docs: [] }
    },
  } as unknown as Payload
}

describe('fileKind for Godot materials and shaders', () => {
  it('classifies .gdshader and .gdshaderinc as shader, .material as material, and .tres with hint as material', () => {
    expect(fileKind('gdshader', 'water.gdshader')).toBe('shader')
    expect(fileKind('gdshaderinc', 'noise.gdshaderinc')).toBe('shader')
    expect(fileKind('material', 'brick.material')).toBe('material')
    expect(fileKind('tres', 'brick.tres')).toBe('engine')
    expect(fileKind('tres', 'brick.tres', 'material')).toBe('material')
    expect(fileKind('code', 'player.gd')).toBe('code')
  })
})

describe('godotMaterialSource & godotShaderSource', () => {
  it('resolves StandardMaterial3D textures and reports missing/unsupported texture slots', async () => {
    const text = `[gd_resource type="StandardMaterial3D" format=3]
[ext_resource type="Texture2D" path="res://tex/albedo.png" id="1"]
[ext_resource type="Texture2D" path="res://tex/missing.png" id="2"]
[ext_resource type="Texture2D" path="res://tex/hdr.exr" id="3"]
[resource]
albedo_texture = ExtResource("1")
normal_enabled = true
normal_texture = ExtResource("2")
emission_enabled = true
emission_texture = ExtResource("3")
`
    const mat = extractGodotMaterial(parseGodotText(text))!
    const payload = mockPayload({
      files: {
        mat: { id: 1, name: 'brick.tres', relPath: 'mat/brick.tres', ext: 'tres', class: 'asset', status: 'present' },
        albedo: { id: 2, name: 'albedo.png', relPath: 'tex/albedo.png', ext: 'png', class: 'asset', status: 'present' },
        exr: { id: 3, name: 'hdr.exr', relPath: 'tex/hdr.exr', ext: 'exr', class: 'asset', status: 'present' },
      },
      metadata: {},
    })
    const meta = {
      material: mat,
      extResources: [
        { type: 'Texture2D', path: 'res://tex/albedo.png', fileRecordId: 2 },
        { type: 'Texture2D', path: 'res://tex/missing.png', fileRecordId: null },
        { type: 'Texture2D', path: 'res://tex/hdr.exr', fileRecordId: 3 },
      ],
    }
    const src = await godotMaterialSource(payload, { id: 1, name: 'brick.tres', ext: 'tres', class: 'asset', status: 'present' }, meta)
    expect(src?.kind).toBe('material')
    if (!src || src.kind !== 'material') return
    expect(src.engine).toBe('godot')
    expect(src.textures.albedo?.url).toBe('/files/2/raw')
    expect(src.missingSlots).toHaveLength(2)
    expect(src.missingSlots.map((m) => m.slot)).toEqual(['normal', 'emission'])
    expect(isPosterable(src)).toBe(true)
    expect(isModelSource(src)).toBe(false)
  })

  it('builds godot-shader source for standalone .gdshader and ShaderMaterial, and gates posters on compatibility', async () => {
    const shaderText = 'shader_type spatial;\nuniform vec4 tint : source_color = vec4(1.0);\nvoid fragment() { ALBEDO = tint.rgb; }\n'
    const particlesText = 'shader_type particles;\nvoid start() {}\n'
    const shMatText = `[gd_resource type="ShaderMaterial" format=3]
[ext_resource type="Shader" path="res://shaders/tint.gdshader" id="1"]
[ext_resource type="Texture2D" path="res://tex/mask.png" id="2"]
[resource]
shader = ExtResource("1")
shader_parameter/tint = Color(1, 0, 0, 1)
shader_parameter/mask = ExtResource("2")
`
    const shSummary = parseGodotShader(shaderText)
    const ptSummary = parseGodotShader(particlesText)
    const shMat = extractGodotMaterial(parseGodotText(shMatText))!

    const payload = mockPayload({
      files: {
        shader: { id: 10, name: 'tint.gdshader', relPath: 'shaders/tint.gdshader', ext: 'gdshader', class: 'asset', status: 'present' },
        particles: { id: 11, name: 'spark.gdshader', relPath: 'shaders/spark.gdshader', ext: 'gdshader', class: 'asset', status: 'present' },
        mat: { id: 12, name: 'tint_mat.tres', relPath: 'mat/tint_mat.tres', ext: 'tres', class: 'asset', status: 'present' },
        mask: { id: 13, name: 'mask.png', relPath: 'tex/mask.png', ext: 'png', class: 'asset', status: 'present' },
      },
      metadata: {
        '10': { 'godot-shader': shSummary as unknown as Record<string, unknown> },
        '11': { 'godot-shader': ptSummary as unknown as Record<string, unknown> },
      },
    })

    const shSrc = await godotShaderFileSource(payload, { id: 10, name: 'tint.gdshader', ext: 'gdshader', class: 'asset', status: 'present' })
    expect(shSrc.kind).toBe('godot-shader')
    expect(isPosterable(shSrc)).toBe(true)

    const ptSrc = await godotShaderFileSource(payload, { id: 11, name: 'spark.gdshader', ext: 'gdshader', class: 'asset', status: 'present' })
    expect(ptSrc.kind).toBe('godot-shader')
    expect(isPosterable(ptSrc)).toBe(false)

    const matSrc = await godotShaderMaterialSource(
      payload,
      { id: 12, name: 'tint_mat.tres', ext: 'tres', class: 'asset', status: 'present' },
      {
        material: shMat,
        extResources: [
          { type: 'Shader', path: 'res://shaders/tint.gdshader', fileRecordId: 10 },
          { type: 'Texture2D', path: 'res://tex/mask.png', fileRecordId: 13 },
        ],
      },
    )
    expect(matSrc.kind).toBe('godot-shader')
    if (matSrc.kind !== 'godot-shader') return
    expect(matSrc.shaderUrl).toBe('/files/10/raw')
    expect(matSrc.materialTextures?.mask?.url).toBe('/files/13/raw')
    expect(matSrc.materialParams?.find((p) => p.name === 'tint')?.value).toEqual([1, 0, 0, 1])
    expect(isPosterable(matSrc)).toBe(true)
  })

  it('collects transitive #include dependencies and reports missing nested includes', async () => {
    const mainSummary = parseGodotShader('shader_type spatial;\n#include "util/alpha.gdshaderinc"\nvoid fragment() { ALBEDO = vec3(1.0); }\n')
    const alphaSummary = parseGodotShader('#include "dither.gdshaderinc"\n#include "missing.gdshaderinc"\n', { isInclude: true })
    const ditherSummary = parseGodotShader('float dither_val() { return 0.5; }\n', { isInclude: true })

    const payload = mockPayload({
      files: {
        main: { id: 20, name: 'vfx.gdshader', relPath: 'shaders/vfx.gdshader', ext: 'gdshader', class: 'asset', status: 'present' },
        alpha: { id: 21, name: 'alpha.gdshaderinc', relPath: 'shaders/util/alpha.gdshaderinc', ext: 'gdshaderinc', class: 'asset', status: 'present' },
        dither: { id: 22, name: 'dither.gdshaderinc', relPath: 'shaders/util/dither.gdshaderinc', ext: 'gdshaderinc', class: 'asset', status: 'present' },
      },
      metadata: {
        '20': { 'godot-shader': mainSummary as unknown as Record<string, unknown> },
        '21': { 'godot-shader': alphaSummary as unknown as Record<string, unknown> },
        '22': { 'godot-shader': ditherSummary as unknown as Record<string, unknown> },
      },
      refs: {
        '20': [{ id: 100, kind: 'include', targetPath: 'shaders/util/alpha.gdshaderinc', targetFileId: 21 }],
        '21': [{ id: 101, kind: 'include', targetPath: 'shaders/util/dither.gdshaderinc', targetFileId: 22 }],
      },
    })

    const src = await godotShaderFileSource(payload, { id: 20, name: 'vfx.gdshader', ext: 'gdshader', class: 'asset', status: 'present' })
    expect(src.kind).toBe('godot-shader')
    if (src.kind !== 'godot-shader') return
    expect(src.includes).toEqual({
      'util/alpha.gdshaderinc': '/files/21/raw',
      'dither.gdshaderinc': '/files/22/raw',
    })
    expect(src.missingIncludes).toEqual(['missing.gdshaderinc'])
  })

  it('resolves Sky wrapper .tres with relative ./sky.exr panorama and Godot decoded SVG/TGA sprites', async () => {
    const skyTres = `[gd_resource type="Sky" format=3]
[ext_resource type="Texture2D" path="./sky.exr" id="1_sky"]
[sub_resource type="PanoramaSkyMaterial" id="1_pano"]
panorama = ExtResource("1_sky")
[resource]
sky_material = SubResource("1_pano")
`
    const { access, docOf, ids } = fakeAccess({
      'skies/night.tres': skyTres,
      'skies/sky.exr': 'EXR',
    })
    const analyzed = await godotAnalyzer.analyze({ file: docOf('skies/night.tres'), access })
    const exrId = ids.get('skies/sky.exr')!
    expect(analyzed.metadata.extResources).toEqual([
      { type: 'Texture2D', path: './sky.exr', fileRecordId: exrId },
    ])

    const skyPayload = mockPayload({
      files: {
        sky: { id: 30, name: 'night.tres', relPath: 'skies/night.tres', ext: 'tres', class: 'asset', status: 'present' },
        exr: { id: exrId, name: 'sky.exr', relPath: 'skies/sky.exr', ext: 'exr', class: 'asset', status: 'present' },
      },
      metadata: {},
    })
    const skySrc = await godotMaterialSource(
      skyPayload,
      { id: 30, name: 'night.tres', ext: 'tres', class: 'asset', status: 'present' },
      analyzed.metadata,
    )
    expect(skySrc?.kind).toBe('material')
    if (skySrc?.kind === 'material') {
      expect(skySrc.engine).toBe('godot')
      expect(skySrc.textures.panorama).toEqual({ url: `/files/${exrId}/raw`, rawPath: './sky.exr' })
      expect(skySrc.missingSlots).toEqual([])
    }

    const spritePayload = mockPayload({
      files: {
        sc: { id: 40, name: 'icon.tscn', relPath: 'ui/icon.tscn', ext: 'tscn', class: 'asset', status: 'present' },
        svg: { id: 41, name: 'logo.svg', relPath: 'ui/logo.svg', ext: 'svg', class: 'asset', status: 'present' },
        sf: { id: 42, name: 'walk.tres', relPath: 'ui/walk.tres', ext: 'tres', class: 'asset', status: 'present' },
        tga: { id: 43, name: 'step.tga', relPath: 'ui/step.tga', ext: 'tga', class: 'asset', status: 'present' },
      },
      metadata: {
        '40': {
          godot: {
            kind: 'scene',
            nodeTypes: { Sprite2D: 1 },
            extResources: [{ type: 'Texture2D', path: 'res://ui/logo.svg', fileRecordId: 41 }],
          },
        },
        '42': {
          godot: {
            kind: 'resource',
            resourceType: 'SpriteFrames',
            extResources: [],
            spriteFrames: [{ name: 'walk', speed: 8, loop: true, frames: [{ fileRecordId: 43 }] }],
          },
        },
      },
    })
    const svgSprite = await getPreviewSource(spritePayload, 40)
    expect(svgSprite).toEqual({ kind: 'image', url: '/files/41/image' })

    const tgaFrames = await getPreviewSource(spritePayload, 42)
    expect(tgaFrames).toEqual({ kind: 'sprite', frames: ['/files/43/image'], fps: 8, playback: 'loop' })
  })
})
