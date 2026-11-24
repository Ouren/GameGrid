/**
 * A PBR calibration model for the lighting-preset checks (B3/B3a): six spheres in a row, spaced 4 units apart
 * (not touching or overlapping in the oblique default camera, so each is its own blob in a screenshot),
 * built in memory with the glTF-Transform Document API. Three dielectrics at albedo 0.8, 0.5 and
 * 0.04, two metals at roughness 0.2 and 0.8, and one emissive sphere. Values are linear
 * baseColorFactor values, never sRGB-encoded. The three dielectrics are diffuse-only (KHR_materials_specular
 * with specularFactor 0), so a patch at a sphere's centre never samples a reflection of a bright emitter and the
 * albedo order 0.8 > 0.5 > 0.04 must hold in every lighting preset. Generated, never a real asset.
 */
import { Document, NodeIO } from '@gltf-transform/core'
import { KHRMaterialsSpecular } from '@gltf-transform/extensions'
import sharp from 'sharp'

export const SPHERE = { radius: 1, spacing: 4, segments: 32, rings: 16 } as const

export interface PbrSphere {
  name: string
  kind: 'dielectric' | 'metal' | 'emissive'
  baseColor: [number, number, number]
  metallic: number
  roughness: number
  emissive?: [number, number, number]
  /** KHR_materials_specular with specularFactor 0: no specular reflection at all. */
  diffuseOnly?: boolean
}

export const PBR_SPHERES: PbrSphere[] = [
  { name: 'dielectric-0.80', kind: 'dielectric', baseColor: [0.8, 0.8, 0.8], metallic: 0, roughness: 0.5, diffuseOnly: true },
  { name: 'dielectric-0.50', kind: 'dielectric', baseColor: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.5, diffuseOnly: true },
  { name: 'dielectric-0.04', kind: 'dielectric', baseColor: [0.04, 0.04, 0.04], metallic: 0, roughness: 0.5, diffuseOnly: true },
  { name: 'metal-rough-0.2', kind: 'metal', baseColor: [0.95, 0.95, 0.95], metallic: 1, roughness: 0.2 },
  { name: 'metal-rough-0.8', kind: 'metal', baseColor: [0.95, 0.95, 0.95], metallic: 1, roughness: 0.8 },
  { name: 'emissive', kind: 'emissive', baseColor: [0.05, 0.05, 0.05], metallic: 0, roughness: 0.5, emissive: [1, 0.5, 0.2] },
]

function sphereGeometry(radius: number, segments: number, rings: number) {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  for (let y = 0; y <= rings; y++) {
    const phi = (y / rings) * Math.PI
    for (let x = 0; x <= segments; x++) {
      const theta = (x / segments) * Math.PI * 2
      const nx = Math.cos(theta) * Math.sin(phi)
      const ny = Math.cos(phi)
      const nz = Math.sin(theta) * Math.sin(phi)
      positions.push(nx * radius, ny * radius, nz * radius)
      normals.push(nx, ny, nz)
    }
  }
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segments; x++) {
      const a = y * (segments + 1) + x
      const b = a + segments + 1
      indices.push(a, a + 1, b, b, a + 1, b + 1) // counter-clockwise seen from outside, matching the outward normals
    }
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint16Array(indices) }
}

/** The calibration GLB: spheres centred on the X axis, the row centred on the origin. */
export async function buildPbrGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const specularExt = doc.createExtension(KHRMaterialsSpecular)
  const buffer = doc.createBuffer()
  const scene = doc.createScene('pbr')
  const geo = sphereGeometry(SPHERE.radius, SPHERE.segments, SPHERE.rings)
  const acc = (type: string, array: Float32Array | Uint16Array) =>
    doc.createAccessor().setType(type as never).setArray(array as never).setBuffer(buffer)
  const positions = acc('VEC3', geo.positions)
  const normals = acc('VEC3', geo.normals)
  const indices = acc('SCALAR', geo.indices)
  const offset = ((PBR_SPHERES.length - 1) * SPHERE.spacing) / 2
  PBR_SPHERES.forEach((s, i) => {
    const material = doc
      .createMaterial(s.name)
      .setBaseColorFactor([...s.baseColor, 1])
      .setMetallicFactor(s.metallic)
      .setRoughnessFactor(s.roughness)
    if (s.emissive) material.setEmissiveFactor(s.emissive)
    if (s.diffuseOnly) material.setExtension('KHR_materials_specular', specularExt.createSpecular().setSpecularFactor(0))
    const prim = doc.createPrimitive().setAttribute('POSITION', positions).setAttribute('NORMAL', normals).setIndices(indices).setMaterial(material)
    const mesh = doc.createMesh(s.name).addPrimitive(prim)
    scene.addChild(doc.createNode(s.name).setMesh(mesh).setTranslation([i * SPHERE.spacing - offset, 0, 0]))
  })
  return new NodeIO().registerExtensions([KHRMaterialsSpecular]).writeBinary(doc)
}

// ------------------------------------------------------------------ pixel checks for presets

/** Mean luminance of a PNG screenshot, 0..255 (Rec. 709 weights), over the whole image. */
export async function meanBrightness(png: Buffer): Promise<number> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let sum = 0
  for (let i = 0; i < data.length; i += info.channels) sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!
  return sum / (data.length / info.channels)
}

/** Share of pixels at or above `level` in every channel (blown out) and at or below `dark` in every channel (crushed). */
export async function clippedShares(png: Buffer, level = 250, dark = 5): Promise<{ blown: number; black: number }> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let blown = 0
  let black = 0
  const n = data.length / info.channels
  for (let i = 0; i < data.length; i += info.channels) {
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
    if (r >= level && g >= level && b >= level) blown++
    if (r <= dark && g <= dark && b <= dark) black++
  }
  return { blown: blown / n, black: black / n }
}

/** Mean absolute per-channel difference (0..255) between two same-sized screenshots; -1 if the sizes differ. */
export async function renderDifference(a: Buffer, b: Buffer): Promise<number> {
  const pa = await sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const pb = await sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  if (pa.info.width !== pb.info.width || pa.info.height !== pb.info.height) return -1
  let sum = 0
  for (let i = 0; i < pa.data.length; i++) sum += Math.abs(pa.data[i]! - pb.data[i]!)
  return sum / pa.data.length
}
