/**
 * Cut-out edges (docs/engines/quake.md "As built (1b-3)"). The GPU makes each smaller mip level by
 * averaging 2 x 2 texels of straight alpha, see-through ones included, so a see-through texel's
 * colour reaches the edge. These tests compute those levels with the same box filter.
 */
import { describe, expect, it } from 'vitest'

import { bleedCutout } from '@/engine/quake/bleed'
import { parsePaletteLmp } from '@/engine/quake/palette'
import { decodeMiptexLump, TextureBudget } from '@/engine/quake/pixels'
import { parseWadDirectory, parseWadHeader } from '@/engine/quake/wad'

import { madeUpPaletteLmp, madeUpRgb, textureWad } from '../helpers/fixturesWad'

interface Level {
  width: number
  height: number
  rgba: Uint8ClampedArray | Float64Array
}

/** One mip step: each texel is the plain average of its 2 x 2, every channel alike. */
function boxFilter({ width, height, rgba }: Level): Level {
  const w = Math.max(1, width >> 1)
  const h = Math.max(1, height >> 1)
  const out = new Float64Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) sum += rgba[(Math.min(y * 2 + dy, height - 1) * width + Math.min(x * 2 + dx, width - 1)) * 4 + c]!
        }
        out[(y * w + x) * 4 + c] = sum / 4
      }
    }
  }
  return { width: w, height: h, rgba: out }
}

const levels = (base: Level): Level[] => {
  const all = [base]
  while (all.at(-1)!.width > 1 || all.at(-1)!.height > 1) all.push(boxFilter(all.at(-1)!))
  return all
}

const texel = (level: Level, x: number, y: number) => [...level.rgba.slice((y * level.width + x) * 4, (y * level.width + x) * 4 + 4)]

/** A decoded `{` texture of our own: opaque where `solid` says, index 255 elsewhere. */
function cutout(width: number, height: number, solid: (x: number, y: number) => boolean, index = 200): Level {
  const wad = textureWad('WAD2', [{ name: '{bars', width, height, index: (x, y) => (solid(x, y) ? index : 255) }])
  const header = parseWadHeader(wad.subarray(0, 12), wad.length)
  const entry = parseWadDirectory(wad.subarray(header.directoryOffset), header, wad.length)[0]!
  const got = decodeMiptexLump(wad.subarray(entry.offset, entry.offset + entry.diskSize), entry, wad.length, 'WAD2', {
    budget: new TextureBudget(),
    palette: parsePaletteLmp(madeUpPaletteLmp()),
  })
  if (!got.ok) throw new Error('no room')
  return got
}

const bled = (level: Level): Level => {
  const rgba = new Uint8ClampedArray(level.rgba)
  bleedCutout(rgba, level.width, level.height)
  return { ...level, rgba }
}

describe('bleedCutout', () => {
  const colour = madeUpRgb(200)
  // Every other column is solid: each 2 x 2 holds two solid and two see-through texels.
  const stripes = () => cutout(8, 8, (x) => x % 2 === 0)

  it('without it, a mip level darkens the edge: the see-through black is averaged in', () => {
    const mip = boxFilter(stripes())
    expect(texel(mip, 1, 1)).toEqual([colour[0] / 2, colour[1] / 2, colour[2] / 2, 127.5])
  })

  it('with it, no mip level darkens the edge, and the alpha is as it was', () => {
    const plain = levels(stripes())
    const fixed = levels(bled(stripes()))
    expect(fixed).toHaveLength(4)
    for (let level = 1; level < fixed.length; level++) {
      const { width, height } = fixed[level]!
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          expect(texel(fixed[level]!, x, y).slice(0, 3), `level ${level}`).toEqual(colour)
          expect(texel(fixed[level]!, x, y)[3]).toBe(texel(plain[level]!, x, y)[3])
        }
      }
    }
  })

  it('reaches every see-through texel, so that even the smallest level keeps the colour', () => {
    const one = bled(cutout(16, 16, (x, y) => x === 3 && y === 12))
    for (let i = 0; i < 256; i++) expect([...one.rgba.slice(i * 4, i * 4 + 4)]).toEqual([...colour, i === 12 * 16 + 3 ? 255 : 0])
    expect(texel(levels(one).at(-1)!, 0, 0).slice(0, 3)).toEqual(colour)
  })

  it('takes the colour of the nearest solid texels, around the edges too, as the texture repeats', () => {
    const rgba = new Uint8ClampedArray(8 * 4)
    rgba.set([200, 0, 0, 255], 0)
    rgba.set([0, 0, 100, 255], 6 * 4)
    const got = bled({ width: 8, height: 1, rgba })
    // Texel 7 sits between texel 6 (blue) and, around the edge, texel 0 (red).
    expect(texel(got, 7, 0)).toEqual([100, 0, 50, 0])
    expect(texel(got, 1, 0)).toEqual([200, 0, 0, 0])
    expect(texel(got, 5, 0)).toEqual([0, 0, 100, 0])
  })

  it('leaves a picture with nothing solid, or nothing see-through, as it is', () => {
    const none = cutout(8, 8, () => false)
    expect(bled(none).rgba).toEqual(none.rgba)
    const all = cutout(8, 8, () => true)
    expect(bled(all).rgba).toEqual(all.rgba)
  })

  it('works on sizes of one texel a side and on sizes that are no power of two', () => {
    for (const [w, h] of [
      [1, 1],
      [1, 7],
      [7, 1],
      [5, 3],
    ] as const) {
      const got = bled(cutout(w, h, (x, y) => x === 0 && y === 0))
      for (let i = 0; i < w * h; i++) expect([...got.rgba.slice(i * 4, i * 4 + 3)]).toEqual(colour)
    }
  })

  it('ends in good time on a large picture with one solid texel', () => {
    const rgba = new Uint8ClampedArray(2048 * 2048 * 4)
    rgba.set([9, 8, 7, 255], 0)
    const started = performance.now()
    bleedCutout(rgba, 2048, 2048)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect([...rgba.slice(-4)]).toEqual([9, 8, 7, 0])
  })

  it('does nothing when the bytes do not match the size', () => {
    const rgba = Uint8ClampedArray.from([1, 2, 3, 255, 0, 0, 0, 0])
    bleedCutout(rgba, 4, 4)
    expect([...rgba]).toEqual([1, 2, 3, 255, 0, 0, 0, 0])
  })
})
