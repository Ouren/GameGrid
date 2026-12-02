// Memory limits inside the git worker. A worker's heap limit does not cover buffers, so the two
// places where isomorphic-git makes a buffer whose size the repository chooses are capped here:
// unpacking an object, and putting a delta's result together. Both patches change only this
// thread: it has its own module instances and its own Buffer.
import zlib from 'node:zlib'

// @ts-expect-error pako 1.x ships no types
import pako from 'pako'

/** The largest object, packed or loose, that is unpacked or rebuilt. A tree of 500k files is about 20 MB. */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024

export function installGitGuard(maxBytes: number = MAX_INFLATED_BYTES): void {
  // isomorphic-git calls pako.inflate for every object it reads. zlib stops at the cap itself.
  ;(pako as unknown as { inflate: (b: Uint8Array) => Uint8Array }).inflate = (b) => zlib.inflateSync(b, { maxOutputLength: maxBytes })

  const concat = Buffer.concat.bind(Buffer)
  Buffer.concat = ((list: readonly Uint8Array[], length?: number) => {
    let total = length ?? 0
    if (length === undefined) for (const part of list) total += part.length
    if (total > maxBytes) throw new RangeError('git object is too large')
    return concat(list as Uint8Array[], length)
  }) as typeof Buffer.concat
}
