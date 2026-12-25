/**
 * Streaming zip-bomb-safe zlib decompression helper using Three.js's bundled `fflate.Unzlib`.
 * Feeds compressed input in fixed chunks and throws immediately if cumulative output exceeds
 * `maxOutputBytes`, preventing unbounded RAM allocation before post-hoc checks.
 */
import { Unzlib } from 'three/examples/jsm/libs/fflate.module.js'

const INPUT_CHUNK_BYTES = 64 * 1024

export function boundedUnzlib(compressed: Uint8Array, maxOutputBytes: number): Uint8Array {
  if (maxOutputBytes <= 0) throw new Error('Compressed stream exceeds safety bound')
  const chunks: Uint8Array[] = []
  let total = 0
  let failure: Error | null = null

  const stream = new Unzlib((chunk, _final) => {
    if (failure) return
    total += chunk.byteLength
    if (total > maxOutputBytes) {
      failure = new Error('Compressed stream exceeds safety bound')
      return
    }
    chunks.push(chunk.slice())
  })

  for (let offset = 0; offset < compressed.byteLength; offset += INPUT_CHUNK_BYTES) {
    const end = Math.min(offset + INPUT_CHUNK_BYTES, compressed.byteLength)
    const isFinal = end >= compressed.byteLength
    stream.push(compressed.subarray(offset, end), isFinal)
    if (failure) throw failure
  }
  if (compressed.byteLength === 0) {
    stream.push(new Uint8Array(0), true)
    if (failure) throw failure
  }

  const out = new Uint8Array(total)
  let pos = 0
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.byteLength
  }
  return out
}
