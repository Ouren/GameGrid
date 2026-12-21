import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  disposeTexture,
  loadBitmapTexture,
  loadHdrExrBuffer,
  makePreviewShapeGeometry,
  makeWhiteFallbackTexture,
  PREVIEW_SHAPES,
} from '@/components/preview/threeMedia'

describe('threeMedia unified 3D texture, HDR, and geometry seam', () => {
  it('generates all 5 preview shapes with uv1 copied for AO maps', () => {
    for (const s of PREVIEW_SHAPES) {
      const geo = makePreviewShapeGeometry(s.id)
      expect(geo.getAttribute('uv')).toBeDefined()
      expect(geo.getAttribute('uv1')).toBeDefined()
      geo.dispose()
    }
  })

  it('closes backing ImageBitmap on disposeTexture and on abort inside loadBitmapTexture', async () => {
    const closeSpy = vi.fn()
    const fakeTex = new THREE.Texture({ close: closeSpy } as unknown as HTMLImageElement)
    const disposeSpy = vi.spyOn(fakeTex, 'dispose')
    disposeTexture(fakeTex)
    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(disposeSpy).toHaveBeenCalledTimes(1)

    const ac = new AbortController()
    const abortedClose = vi.fn()
    const out = await loadBitmapTexture('http://localhost/tex.png', {
      srgb: true,
      signal: ac.signal,
      fetchFn: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      createBitmapFn: async () => {
        ac.abort()
        return { close: abortedClose } as unknown as ImageBitmap
      },
    })
    expect(out).toBeNull()
    expect(abortedClose).toHaveBeenCalledTimes(1)
  })

  it('creates a 1x1 white RGBA fallback DataTexture', () => {
    const tex = makeWhiteFallbackTexture()
    expect(tex.image.width).toBe(1)
    expect(tex.image.height).toBe(1)
    expect(Array.from(tex.image.data!)).toEqual([255, 255, 255, 255])
    tex.dispose()
  })

  it('enforces HDR_VIEWER_MAX_PIXELS in loadHdrExrBuffer without mounting React', async () => {
    const hugeHdr = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 10000 +X 10000\n'
    const ac = new AbortController()
    const res = await loadHdrExrBuffer('http://localhost/huge.hdr', 'hdr', ac.signal, async () =>
      new Response(new TextEncoder().encode(hugeHdr), { status: 200 }),
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toBe('too-large')
  })
})
