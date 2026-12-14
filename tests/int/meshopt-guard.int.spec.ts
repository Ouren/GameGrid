import { describe, expect, it } from 'vitest'

import { inspectMeshoptGltf, MAX_MESHOPT_DECODED_BYTES } from '@/components/preview/meshoptGuard'

function makeGlb(json: Record<string, unknown>): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4
  const jl = jsonBytes.byteLength + pad
  const out = new Uint8Array(12 + 8 + jl)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, out.byteLength, true)
  dv.setUint32(12, jl, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + jl)
  out.set(jsonBytes, 20)
  return out.buffer
}

function makeGltf(json: Record<string, unknown>): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(json)).buffer
}

describe('inspectMeshoptGltf', () => {
  it('returns usesMeshopt=false for standard GLBs without touching decoder', () => {
    const glb = makeGlb({ asset: { version: '2.0' }, buffers: [{ byteLength: 12 }], bufferViews: [{ buffer: 0, byteLength: 12 }] })
    expect(inspectMeshoptGltf(glb)).toEqual({ usesMeshopt: false, decodedBytes: 0 })
  })

  it('detects EXT_meshopt_compression in GLB and .gltf JSON and sums decodedBytes', () => {
    const doc = {
      asset: { version: '2.0' },
      extensionsUsed: ['EXT_meshopt_compression'],
      buffers: [{ byteLength: 64 }, { byteLength: 400, extensions: { EXT_meshopt_compression: { fallback: true } } }],
      bufferViews: [
        { buffer: 1, byteLength: 120, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: 32, byteStride: 12, count: 10, mode: 'ATTRIBUTES' } } },
        { buffer: 1, byteLength: 60, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 32, byteLength: 16, byteStride: 4, count: 15, mode: 'TRIANGLES' } } },
      ],
    }
    expect(inspectMeshoptGltf(makeGlb(doc))).toEqual({ usesMeshopt: true, decodedBytes: 180 })
    expect(inspectMeshoptGltf(makeGltf(doc))).toEqual({ usesMeshopt: true, decodedBytes: 180 })
  })

  it('rejects negative/invalid stride or count and > 256 MiB decoded buffers', () => {
    expect(() =>
      inspectMeshoptGltf(
        makeGlb({
          asset: { version: '2.0' },
          bufferViews: [{ buffer: 0, extensions: { EXT_meshopt_compression: { count: -1, byteStride: 12 } } }],
        }),
      ),
    ).toThrow(/invalid count/)

    expect(() =>
      inspectMeshoptGltf(
        makeGlb({
          asset: { version: '2.0' },
          bufferViews: [{ buffer: 0, extensions: { EXT_meshopt_compression: { count: 10, byteStride: 0 } } }],
        }),
      ),
    ).toThrow(/invalid byteStride/)

    expect(() =>
      inspectMeshoptGltf(
        makeGlb({
          asset: { version: '2.0' },
          bufferViews: [{ buffer: 0, extensions: { EXT_meshopt_compression: { count: Math.ceil(MAX_MESHOPT_DECODED_BYTES / 12) + 1, byteStride: 12 } } }],
        }),
      ),
    ).toThrow(/256 MiB cap/)
  })
})
