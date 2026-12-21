import { describe, expect, it } from 'vitest'

import { usdAnalyzer } from '@/analysis/usd'
import type { FileDoc } from '@/analysis/types'
import { parseUsdaText } from '@/engine/usd/parse'
import { usdFacts } from '@/model/facts'
import { extractFileSpecs } from '@/model/fileSpecs'
import { usdMaterialSource } from '@/preview/extraMaterials'
import { finalizePbrMaterialSource } from '@/preview/pbrMaterial'
import { createDefaultPbrMaterial } from '@/engine/scene3d'
import type { FileAccess } from '@/storage/fileAccess'

function fakeUsdAccess(bytes: Uint8Array, relPath: string): { access: FileAccess; file: FileDoc } {
  const name = relPath.split('/').pop()!
  const ext = name.split('.').pop()!
  return {
    access: {
      async readBytes(_id: string | number, maxBytes?: number) {
        return maxBytes !== undefined ? bytes.subarray(0, maxBytes) : bytes
      },
    } as unknown as FileAccess,
    file: { id: 202, name, relPath, ext, size: bytes.byteLength } as unknown as FileDoc,
  }
}

function buildStoredZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const chunks: Uint8Array[] = []
  let total = 0
  for (const e of entries) {
    const nameBytes = new TextEncoder().encode(e.name)
    const hdr = new Uint8Array(30 + nameBytes.length)
    const dv = new DataView(hdr.buffer)
    dv.setUint32(0, 0x04034b50, true)
    dv.setUint16(4, 20, true)
    dv.setUint16(6, 0, true)
    dv.setUint16(8, 0, true) // method = 0 (stored)
    dv.setUint32(18, e.data.length, true)
    dv.setUint32(22, e.data.length, true)
    dv.setUint16(26, nameBytes.length, true)
    hdr.set(nameBytes, 30)
    chunks.push(hdr, e.data)
    total += hdr.length + e.data.length
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

function buildUsdcHeader(sections: string[]): Uint8Array {
  // PXR-USDC + 8 version bytes + 8-byte tocOffset (at offset 16..24, after the 88-byte bootstrap header)
  const tocOffset = 88
  const total = tocOffset + 8 + sections.length * 32
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  const magic = 'PXR-USDC'
  for (let i = 0; i < 8; i++) out[i] = magic.charCodeAt(i)
  out[8] = 0
  out[9] = 9
  out[10] = 0
  dv.setUint32(16, tocOffset, true)
  dv.setUint32(20, 0, true)
  dv.setUint32(tocOffset, sections.length, true)
  dv.setUint32(tocOffset + 4, 0, true)
  sections.forEach((sec, idx) => {
    const base = tocOffset + 8 + idx * 32
    for (let i = 0; i < Math.min(16, sec.length); i++) out[base + i] = sec.charCodeAt(i)
  })
  return out
}

describe('OpenUSD analyzer (.usda, .usdc, .usdz)', () => {
  it('parses .usda stage metadata, prim counts, variants, sublayers, payloads, references, and textures', async () => {
    const usda = `#usda 1.0
(
    defaultPrim = "Robot"
    metersPerUnit = 1.0
    upAxis = "Y"
    startTimeCode = 1
    endTimeCode = 120
    framesPerSecond = 24
    subLayers = [
        @./lookdev.usda@
    ]
)

def Xform "Robot" (
    prepend payload = @./robot_geo.usdc@
    prepend references = @./rig_base.usda@
    variants = {
        string shadingVariant = "clean"
    }
    prepend variantSets = "shadingVariant"
)
{
    variantSet "shadingVariant" = {
        "clean" {}
        "damaged" {}
    }
    def Mesh "Body" {}
    def Material "MetalMat" {
        def Shader "PreviewSurface" {
            asset inputs:diffuseColor:texture = @./tex/albedo.png@
        }
    }
    def Skeleton "Skel" {}
}
`
    const { access, file } = fakeUsdAccess(new TextEncoder().encode(usda), 'usd/robot.usda')
    const res = await usdAnalyzer.analyze({ file, access })
    expect(res.notApplicable).toBeUndefined()
    expect(res.tags).toEqual(expect.arrayContaining(['usd', 'usd-usda', 'rigged', 'variants']))
    expect(res.metadata).toMatchObject({
      format: 'usda',
      version: '1.0',
      upAxis: 'Y',
      metersPerUnit: 1,
      defaultPrim: 'Robot',
      startTimeCode: 1,
      endTimeCode: 120,
      fps: 24,
      variantSets: ['shadingVariant'],
    })
    expect(res.metadata.primCounts).toMatchObject({ mesh: 1, xform: 1, material: 1, shader: 1, skeleton: 1 })
    expect(res.references).toEqual(
      expect.arrayContaining([
        { kind: 'sublayer', targetPath: 'usd/lookdev.usda' },
        { kind: 'payload', targetPath: 'usd/robot_geo.usdc' },
        { kind: 'usd-reference', targetPath: 'usd/rig_base.usda' },
        { kind: 'usd-texture', targetPath: 'usd/tex/albedo.png' },
      ]),
    )

    const facts = usdFacts('usd', res.metadata)
    expect(facts?.rows.some((r) => r.label === 'Default prim' && r.value === 'Robot')).toBe(true)
    const specs = extractFileSpecs({ ext: 'usda', size: 1024 }, [{ analyzer: 'usd', data: res.metadata }])
    expect(specs).toMatchObject({ category: 'scene', sourceScope: 'composed', meshes: 1, materials: 1, bones: 1 })
  })

  it('reads .usdc Crate headers and .usdz stored ZIP archives', async () => {
    const usdc = buildUsdcHeader(['TOKENS', 'STRINGS', 'FIELDS', 'SPECS'])
    const c = fakeUsdAccess(usdc, 'usd/mesh.usdc')
    const cRes = await usdAnalyzer.analyze(c)
    expect(cRes.metadata.format).toBe('usdc')
    expect(cRes.metadata.usdcSections).toEqual(['TOKENS', 'STRINGS', 'FIELDS', 'SPECS'])

    const rootUsda = `#usda 1.0\n(\n  defaultPrim = "Crate"\n  upAxis = "Z"\n)\ndef Mesh "Crate" {}\n`
    const usdz = buildStoredZip([
      { name: 'crate.usda', data: new TextEncoder().encode(rootUsda) },
      { name: 'textures/wood.png', data: new Uint8Array([1, 2, 3, 4]) },
    ])
    const z = fakeUsdAccess(usdz, 'usd/crate.usdz')
    const zRes = await usdAnalyzer.analyze(z)
    expect(zRes.metadata.format).toBe('usdz')
    expect(zRes.metadata.upAxis).toBe('Z')
    expect(zRes.metadata.usdzEntries).toEqual(['crate.usda', 'textures/wood.png'])
  })

  it('returns notApplicable for invalid USD bytes', async () => {
    const bad = fakeUsdAccess(new TextEncoder().encode('corrupt bytes'), 'usd/bad.usd')
    const res = await usdAnalyzer.analyze(bad)
    expect(res.notApplicable).toBe(true)
  })

  it('preserves sublayer and payload reference kinds across multi-line .usda arrays', async () => {
    const usda = `#usda 1.0
(
  defaultPrim = "World"
  subLayers = [
    @./layers/lighting.usda@,
    @./layers/audio.usda@
  ]
)
def Xform "World" (
  prepend payload = [
    @./geo/hero_a.usdc@,
    @./geo/hero_b.usdc@
  ]
) {}
`
    const { file, access } = fakeUsdAccess(new TextEncoder().encode(usda), 'usd/world.usda')
    const res = await usdAnalyzer.analyze({ file, access })
    expect(res.references).toEqual([
      { kind: 'sublayer', targetPath: 'usd/layers/lighting.usda' },
      { kind: 'sublayer', targetPath: 'usd/layers/audio.usda' },
      { kind: 'payload', targetPath: 'usd/geo/hero_a.usdc' },
      { kind: 'payload', targetPath: 'usd/geo/hero_b.usdc' },
    ])
  })

  it('extracts UsdPreviewSurface material definitions and builds a USD MaterialSource', async () => {
    const usda = `#usda 1.0
def Material "CarPaint" {
    def Shader "PreviewSurface" {
        uniform token info:id = "UsdPreviewSurface"
        color3f inputs:diffuseColor = (0.8, 0.1, 0.1)
        float inputs:metallic = 0.9
        float inputs:roughness = 0.25
        float inputs:clearcoat = 1.0
        float inputs:clearcoatRoughness = 0.05
        float inputs:ior = 1.5
        float inputs:opacity = 0.9
        color3f inputs:diffuseColor.connect = </CarPaint/AlbedoTex.outputs:rgb>
    }
    def Shader "AlbedoTex" {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @./tex/paint_albedo.png@
    }
}
`
    const parsed = parseUsdaText(usda)
    expect(parsed.materials).toHaveLength(1)
    expect(parsed.materials![0]).toMatchObject({
      name: 'CarPaint',
      diffuseColor: [0.8, 0.1, 0.1],
      metallic: 0.9,
      roughness: 0.25,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      ior: 1.5,
      opacity: 0.9,
      maps: { albedo: './tex/paint_albedo.png' },
    })

    const fakePayload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return { docs: [{ id: 1, kind: 'usd-texture', targetPath: 'tex/paint_albedo.png', targetFileId: '42' }], totalDocs: 1 }
        }
        return {
          docs: [{ id: 42, name: 'paint_albedo.png', relPath: 'tex/paint_albedo.png', ext: 'png', class: 'asset', status: 'present' }],
          totalDocs: 1,
        }
      },
    }
    const src = await usdMaterialSource(
      fakePayload as never,
      { id: 7, name: 'car.usda', relPath: 'car.usda', ext: 'usda', class: 'asset', status: 'present' },
      parsed as unknown as Record<string, unknown>,
    )
    expect(src?.kind).toBe('material')
    if (src?.kind !== 'material') return
    expect(src.engine).toBe('usd')
    expect(src.material).toMatchObject({
      metallic: 0.9,
      roughness: 0.25,
      clearcoatEnabled: true,
      clearcoat: 1,
      transmissionEnabled: true,
    })
  })

  it('regression: handles Allman braces, comments/strings with braces, scientific notation, relative .connect paths, and explicit .connect priority', () => {
    const usda = `#usda 1.0
# comment with stray closing brace }
def Material "Paint"
{
    string customData:note = "hello } world"
    def Shader "S"
    {
        uniform token info:id = "UsdPreviewSurface"
        color3f inputs:diffuseColor = (.5, 0.1, 1e-2)
        float inputs:roughness = 1e-05
        color3f inputs:diffuseColor.connect = <AlbedoTex.outputs:rgb>
        normal3f inputs:normal.connect = <Normal_Height.outputs:rgb>
    }
    def Shader "AlbedoTex"
    {
        asset inputs:file = @./tex/albedo.png@
    }
    def Shader "Normal_Height"
    {
        asset inputs:file = @./tex/normal.png@
    }
}
`
    const parsed = parseUsdaText(usda)
    expect(parsed.materials).toHaveLength(1)
    const mat = parsed.materials![0]!
    expect(mat.name).toBe('Paint')
    expect(mat.diffuseColor).toEqual([0.5, 0.1, 0.01])
    expect(mat.roughness).toBeCloseTo(1e-5, 8)
    expect(mat.maps?.albedo).toBe('./tex/albedo.png')
    expect(mat.maps?.normal).toBe('./tex/normal.png')
  })

  it('preserves alpha-scissor transparency when an opacity texture is bound', () => {
    const base = createDefaultPbrMaterial({ transparency: 'alpha-scissor', alphaScissorThreshold: 0.5 })
    const out = finalizePbrMaterialSource('usd', 9, base, { opacity: { url: '/files/1/raw' } }, [])
    expect(out.material).toMatchObject({
      opacityMapEnabled: true,
      transparency: 'alpha-scissor',
    })
  })
})
