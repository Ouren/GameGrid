import { describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { getPreviewSource, KTX2_PREVIEW_MAX_BYTES } from '@/preview'
import { isModelSource } from '@/preview/poster'
import { isPosterMetaEligible } from '@/preview/posterPolicy'

function mockPayload(file: Record<string, unknown>, metaByAnalyzer: Record<string, Record<string, unknown> | null> = {}): Payload {
  return {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: { and?: Array<{ analyzer?: { equals?: string } }> } }) => {
      if (collection === 'files') return { docs: [file] }
      if (collection === 'file-metadata') {
        const analyzer = where?.and?.find((w) => w.analyzer)?.analyzer?.equals
        const data = analyzer ? metaByAnalyzer[analyzer] ?? null : null
        return { docs: data ? [{ analyzer, data }] : [] }
      }
      return { docs: [] }
    }),
  } as unknown as Payload
}

describe('v1.5.5 preview routing (KTX2, BPTC DDS, VOX, BBMODEL, USD)', () => {
  it('routes .ktx2 to ktx2-image with header metadata and enforces size cap', async () => {
    const p = mockPayload(
      { id: 10, name: 'albedo.ktx2', ext: 'ktx2', class: 'asset', status: 'present', size: 1024 },
      { image: { width: 512, height: 512, pixelFormat: 'RGBA8', compression: 'Zstd', mipmaps: 10, cubemap: false } },
    )
    expect(await getPreviewSource(p, 10)).toEqual({
      kind: 'ktx2-image',
      url: '/files/10/raw',
      width: 512,
      height: 512,
      pixelFormat: 'RGBA8',
      compression: 'Zstd',
      mipmaps: 10,
    })

    const huge = mockPayload({ id: 11, name: 'huge.ktx2', ext: 'ktx2', class: 'asset', status: 'present', size: KTX2_PREVIEW_MAX_BYTES + 1 })
    expect(await getPreviewSource(huge, 11)).toEqual({ kind: 'none', reason: 'too large to preview (over 128 MB)' })
  })

  it('bypasses stale imageAnalyzer v1 decodable:false rows for BC6H/BC7 DDS', async () => {
    const bc7 = mockPayload(
      { id: 12, name: 'tex.dds', ext: 'dds', class: 'asset', status: 'present', size: 4096 },
      { image: { decodable: false, compression: 'BC7', dxgiFormat: 98 } },
    )
    expect(await getPreviewSource(bc7, 12)).toEqual({ kind: 'image', url: '/files/12/image' })

    const bc6h = mockPayload(
      { id: 13, name: 'env.dds', ext: 'dds', class: 'asset', status: 'present', size: 4096 },
      { image: { decodable: false, compression: 'BC6H', dxgiFormat: 95 } },
    )
    expect(await getPreviewSource(bc6h, 13)).toEqual({ kind: 'image', url: '/files/13/image' })

    // Still blocks genuinely undecoded DDS formats like RGBA32F
    const f32 = mockPayload(
      { id: 14, name: 'raw.dds', ext: 'dds', class: 'asset', status: 'present', size: 4096 },
      { image: { decodable: false, compression: 'RGBA32F', dxgiFormat: 2 } },
    )
    expect(await getPreviewSource(f32, 14)).toEqual({ kind: 'none', reason: 'RGBA32F textures are not previewed' })
  })

  it('routes .vox, .bbmodel, and mesh-bearing .usda to model sources and marks them posterable', async () => {
    const vox = await getPreviewSource(mockPayload({ id: 20, name: 'castle.vox', ext: 'vox', class: 'asset', status: 'present', size: 1000 }), 20)
    expect(vox.kind).toBe('vox')
    expect(isModelSource(vox)).toBe(true)

    const bb = await getPreviewSource(mockPayload({ id: 21, name: 'mob.bbmodel', ext: 'bbmodel', class: 'asset', status: 'present', size: 1000 }), 21)
    expect(bb.kind).toBe('bbmodel')
    expect(isModelSource(bb)).toBe(true)

    const usdMesh = await getPreviewSource(
      mockPayload(
        { id: 22, name: 'prop.usda', ext: 'usda', class: 'asset', status: 'present', size: 2000 },
        { usd: { format: 'usda', primCounts: { mesh: 2 }, materials: [], textures: [] } },
      ),
      22,
    )
    expect(usdMesh.kind).toBe('usd')
    expect(isModelSource(usdMesh)).toBe(true)
    expect(isPosterMetaEligible('usda', { primCounts: { mesh: 2 }, materials: [], textures: [] })).toBe(true)
  })
})
