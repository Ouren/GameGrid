import { describe, expect, it } from 'vitest'

import { summarizeGltfJson } from '@/engine/mesh/gltfHeader'
import {
  inspectBasisuGltf,
  inspectDracoGltf,
  inspectMeshoptGltf,
  MAX_DRACO_COMPRESSED_BYTES,
  MAX_DRACO_INDICES,
  MAX_DRACO_VERTICES,
} from '@/components/preview/meshoptGuard'

function makeGlb(json: Record<string, unknown>, binBytes = 16): ArrayBuffer {
  const jsonText = JSON.stringify(json)
  const jsonRaw = new TextEncoder().encode(jsonText)
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4
  const jsonLen = jsonRaw.byteLength + jsonPad
  const total = 12 + 8 + jsonLen + 8 + binBytes
  const buf = new ArrayBuffer(total)
  const dv = new DataView(buf)
  const u8 = new Uint8Array(buf)
  dv.setUint32(0, 0x46546c67, true) // 'glTF'
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonLen, true)
  dv.setUint32(16, 0x4e4f534a, true) // 'JSON'
  u8.set(jsonRaw, 20)
  for (let i = 0; i < jsonPad; i++) u8[20 + jsonRaw.byteLength + i] = 0x20
  const binHeader = 20 + jsonLen
  dv.setUint32(binHeader, binBytes, true)
  dv.setUint32(binHeader + 4, 0x004e4942, true) // 'BIN\0'
  return buf
}

describe('glTF extension guards (Draco, BasisU, meshopt)', () => {
  it('accepts a plain GLB with no compression extensions', () => {
    const glb = makeGlb({ asset: { version: '2.0' }, meshes: [] })
    expect(inspectDracoGltf(glb)).toEqual({ usesDraco: false, vertices: 0, indices: 0, compressedBytes: 0 })
    expect(inspectBasisuGltf(glb)).toEqual({ usesBasisu: false })
    expect(inspectMeshoptGltf(glb)).toEqual({ usesMeshopt: false, decodedBytes: 0 })
  })

  it('detects and sums valid KHR_draco_mesh_compression primitives', () => {
    const glb = makeGlb({
      asset: { version: '2.0' },
      extensionsUsed: ['KHR_draco_mesh_compression'],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4096 }],
      accessors: [{ count: 120 }, { count: 360 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              indices: 1,
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
            },
            {
              attributes: { POSITION: 0 },
              indices: 1,
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
            },
          ],
        },
      ],
    })
    // Same bufferView referenced twice should only count its compressed byteLength once.
    expect(inspectDracoGltf(glb)).toEqual({ usesDraco: true, vertices: 240, indices: 720, compressedBytes: 4096 })
  })

  it('rejects Draco primitive with invalid bufferView index', () => {
    const glb = makeGlb({
      asset: { version: '2.0' },
      bufferViews: [],
      accessors: [{ count: 10 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              extensions: { KHR_draco_mesh_compression: { bufferView: 3, attributes: {} } },
            },
          ],
        },
      ],
    })
    expect(() => inspectDracoGltf(glb)).toThrow(/bufferView/i)
  })

  it('rejects Draco vertex, index, and compressed payload caps', () => {
    const overVerts = makeGlb({
      asset: { version: '2.0' },
      bufferViews: [{ buffer: 0, byteLength: 64 }],
      accessors: [{ count: MAX_DRACO_VERTICES + 1 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: {} } },
            },
          ],
        },
      ],
    })
    expect(() => inspectDracoGltf(overVerts)).toThrow(/vertex/i)

    const overIndices = makeGlb({
      asset: { version: '2.0' },
      bufferViews: [{ buffer: 0, byteLength: 64 }],
      accessors: [{ count: 10 }, { count: MAX_DRACO_INDICES + 1 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              indices: 1,
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: {} } },
            },
          ],
        },
      ],
    })
    expect(() => inspectDracoGltf(overIndices)).toThrow(/index/i)

    const overBytes = makeGlb({
      asset: { version: '2.0' },
      bufferViews: [{ buffer: 0, byteLength: MAX_DRACO_COMPRESSED_BYTES + 1 }],
      accessors: [{ count: 3 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: {} } },
            },
          ],
        },
      ],
    })
    expect(() => inspectDracoGltf(overBytes)).toThrow(/compressed/i)
  })

  it('detects KHR_texture_basisu in both inspectBasisuGltf and summarizeGltfJson', () => {
    const json = {
      asset: { version: '2.0' },
      textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    }
    const glb = makeGlb(json)
    expect(inspectBasisuGltf(glb)).toEqual({ usesBasisu: true })
    expect(summarizeGltfJson(json).usesBasisu).toBe(true)
  })
})
