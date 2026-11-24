/**
 * 2D fixtures for the step-5 gate (docs/contracts/step-5-analysis.md §4, §6), made with sharp.
 * Everything is generated: tiny, deterministic, no real assets.
 */
import sharp from 'sharp'

export interface Fixture2d {
  files: Record<string, Uint8Array>
  main: string
  expected: {
    /** Exact derived tags (sorted). Omitted when only a subset is certain. */
    tags?: string[]
    /** Tags that must be present when `tags` is omitted. */
    mustHave?: string[]
    mustNotHave?: string[]
    metadata: Record<string, unknown>
    /** True when the analyzer should also write a thumbnail. */
    thumbnail: boolean
  }
}

const solid = (width: number, height: number, channels: 3 | 4, alpha = 1) =>
  sharp({
    create: {
      width,
      height,
      channels,
      background: channels === 4 ? { r: 200, g: 30, b: 30, alpha } : { r: 200, g: 30, b: 30 },
    },
  })

export const pngBytes = async (width: number, height: number, channels: 3 | 4 = 3, alpha = 1): Promise<Uint8Array> =>
  new Uint8Array(await solid(width, height, channels, alpha).png().toBuffer())

export async function buildFixtures2d(): Promise<Record<string, Fixture2d>> {
  const out: Record<string, Fixture2d> = {}

  out.alpha = {
    files: { '2d/alpha.png': await pngBytes(64, 64, 4, 0.5) },
    main: '2d/alpha.png',
    expected: {
      tags: ['alpha', 'image', 'power-of-two'],
      metadata: { width: 64, height: 64, format: 'png', channels: 4, hasAlpha: true, frames: 1 },
      thumbnail: true,
    },
  }

  out.powerOfTwo = {
    files: { '2d/pot.png': await pngBytes(256, 128, 3) },
    main: '2d/pot.png',
    expected: {
      tags: ['image', 'power-of-two'],
      metadata: { width: 256, height: 128, format: 'png', channels: 3, hasAlpha: false, frames: 1 },
      thumbnail: true,
    },
  }

  out.nonPowerOfTwo = {
    files: { '2d/npot.png': await pngBytes(100, 60, 3) },
    main: '2d/npot.png',
    expected: {
      tags: ['image'],
      metadata: { width: 100, height: 60, format: 'png', channels: 3, hasAlpha: false, frames: 1 },
      thumbnail: true,
    },
  }

  // One side above 4096 pixels, but only a few rows, so the file stays tiny.
  out.oversize = {
    files: { '2d/wide.png': await pngBytes(4100, 4, 3) },
    main: '2d/wide.png',
    expected: {
      tags: ['image', 'oversize'],
      metadata: { width: 4100, height: 4, format: 'png', frames: 1 },
      thumbnail: true,
    },
  }

  // Animated WebP, three 16x16 frames (frames are stacked vertically in the raw input).
  {
    const frame = (r: number) => Buffer.alloc(16 * 16 * 3, r)
    const raw = Buffer.concat([frame(40), frame(120), frame(200)])
    const webp = await sharp(raw, { raw: { width: 16, height: 48, channels: 3, pageHeight: 16 } as never })
      .webp({ loop: 0, delay: [100, 100, 100] })
      .toBuffer()
    out.animated = {
      files: { '2d/anim.webp': new Uint8Array(webp) },
      main: '2d/anim.webp',
      expected: {
        mustHave: ['image', 'animated', 'power-of-two'],
        mustNotHave: ['oversize'],
        metadata: { width: 16, height: 16, format: 'webp', frames: 3 },
        thumbnail: true,
      },
    }
  }

  // PNG signature followed by garbage: sharp must fail, the run must record an error.
  out.corrupt = {
    files: {
      '2d/corrupt.png': new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ...Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff),
      ]),
    },
    main: '2d/corrupt.png',
    expected: { tags: [], metadata: {}, thumbnail: false },
  }

  return out
}
