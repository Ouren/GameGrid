import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { buildGodotShaderScene } from '@/components/preview/godot/buildGodotShader'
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

  it('disposes previously loaded sampler textures if a later sampler fetch aborts in buildGodotShaderScene', async () => {
    const closeFirst = vi.fn()
    const ac = new AbortController()
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        call++
        if (url.endsWith('first.png')) {
          return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
        }
        ac.abort()
        throw new DOMException('Aborted', 'AbortError')
      }),
    )
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: closeFirst }) as unknown as ImageBitmap),
    )

    try {
      const res = await buildGodotShaderScene(
        {
          kind: 'godot-shader',
          fileRecordId: 1,
          embeddedCode: `shader_type spatial;
uniform sampler2D tex_a;
uniform sampler2D tex_b;
void fragment() { ALBEDO = texture(tex_a, UV).rgb * texture(tex_b, UV).rgb; }`,
          shaderType: 'spatial',
          renderModes: [],
          usesTime: false,
          includes: {},
          missingIncludes: [],
          compatibility: 'full',
          compatibilityNotes: [],
          materialTextures: {
            tex_a: { url: 'http://localhost/first.png', rawPath: 'res://first.png' },
            tex_b: { url: 'http://localhost/second.png', rawPath: 'res://second.png' },
          },
        },
        ac.signal,
      )
      expect(call).toBe(2)
      expect(res).toEqual({ ok: false, reason: 'aborted', warnings: [] })
      expect(closeFirst).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
