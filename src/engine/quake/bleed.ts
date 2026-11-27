/**
 * Colour under the see-through texels of a cut-out texture (docs/engines/quake.md "As built
 * (1b-3)"). The GPU makes each smaller mip level by averaging straight alpha texels, see-through ones
 * included, so see-through black would darken every edge. Each see-through texel therefore takes the
 * average colour of its nearest solid neighbours; its alpha stays 0, so nothing more shows. Pure,
 * linear in the number of texels. Every texel is reached, because the smallest levels average texels
 * that are far apart.
 */

/** State of a texel while the colours spread. */
const EMPTY = 0
const QUEUED = 1
const COLOURED = 2

/** In place. `rgba` is straight alpha, first row first. Bytes that do not fit the size are left alone. */
export function bleedCutout(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): void {
  const texels = width * height
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || rgba.length !== texels * 4) return

  const state = new Uint8Array(texels)
  let solid = 0
  for (let i = 0; i < texels; i++) {
    if (rgba[i * 4 + 3] !== 0) {
      state[i] = COLOURED
      solid++
    }
  }
  if (solid === 0 || solid === texels) return

  // Each texel is queued once: the queue is its own list of rings, nearest first.
  const queue = new Int32Array(texels - solid)
  let end = 0
  const around = new Int32Array(4)
  /** The four neighbours. The texture repeats, so the edges meet. */
  const neighbours = (at: number): Int32Array => {
    const x = at % width
    const row = at - x
    around[0] = row + (x === 0 ? width - 1 : x - 1)
    around[1] = row + (x === width - 1 ? 0 : x + 1)
    around[2] = row === 0 ? texels - width + x : at - width
    around[3] = row === texels - width ? x : at + width
    return around
  }
  const queueEmptyNeighbours = (at: number) => {
    for (const next of neighbours(at)) {
      if (state[next] !== EMPTY) continue
      state[next] = QUEUED
      queue[end++] = next
    }
  }
  for (let i = 0; i < texels; i++) if (state[i] === COLOURED) queueEmptyNeighbours(i)

  for (let start = 0; start < end; ) {
    const ringEnd = end
    for (let q = start; q < ringEnd; q++) {
      const at = queue[q]!
      let r = 0
      let g = 0
      let b = 0
      let count = 0
      for (const next of neighbours(at)) {
        // Only rings before this one, so that the order within a ring changes nothing.
        if (state[next] !== COLOURED) continue
        r += rgba[next * 4]!
        g += rgba[next * 4 + 1]!
        b += rgba[next * 4 + 2]!
        count++
      }
      rgba[at * 4] = Math.round(r / count)
      rgba[at * 4 + 1] = Math.round(g / count)
      rgba[at * 4 + 2] = Math.round(b / count)
    }
    for (let q = start; q < ringEnd; q++) state[queue[q]!] = COLOURED
    for (let q = start; q < ringEnd; q++) queueEmptyNeighbours(queue[q]!)
    start = ringEnd
  }
}
