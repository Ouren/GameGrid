/**
 * Two preview-side workarounds for three.js FBXLoader (pure; no three.js, no files).
 *
 * 1. FBXLoader keeps only the text after the last backslash of a texture path, so
 *    `textures\wood\a.png` would lose its folders before our URL policy ever sees it. We turn `\` into
 *    `/` inside the file-name string properties of a binary FBX first (same length, so offsets hold).
 * 2. FBXLoader makes object URLs for embedded images and never revokes them; `captureObjectUrls`
 *    records the ones made during a synchronous call so the caller can revoke them.
 */
const MAGIC = 'Kaydara FBX Binary  \u0000'
const HEADER_BYTES = 27
const NAME_NODES = new Set(['RelativeFilename', 'Filename', 'FileName'])
const MAX_NODES = 2_000_000
const MAX_DEPTH = 64
const FIXED: Record<string, number> = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 }
const ARRAYS = new Set(['f', 'd', 'l', 'i', 'b'])

/**
 * Rewrites `\` to `/` in place in the file-name strings of a binary FBX. Every offset is checked;
 * anything unexpected stops the walk and leaves the rest as it was (FBXLoader then deals with it).
 * Text (ASCII) FBX is left alone. Returns the number of strings changed.
 */
export function normalizeFbxPathStrings(buffer: ArrayBuffer): number {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const len = bytes.length
  if (len < HEADER_BYTES) return 0
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) return 0
  const wide = view.getUint32(23, true) >= 7500
  const word = wide ? 8 : 4
  const recordHead = word * 3 + 1
  const readWord = (at: number) => (wide ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true))
  let nodes = 0
  let changed = 0

  /** Walks sibling records from `at` up to `limit`. Returns false to abandon the whole walk. */
  const walk = (start: number, limit: number, depth: number): boolean => {
    let at = start
    while (at + recordHead <= limit) {
      const end = readWord(at)
      if (end === 0) return true // null record: end of this list
      const numProps = readWord(at + word)
      const propBytes = readWord(at + word * 2)
      const nameLen = bytes[at + word * 3]!
      const nameAt = at + recordHead
      const propsAt = nameAt + nameLen
      const childrenAt = propsAt + propBytes
      if (++nodes > MAX_NODES || end <= at || end > limit || childrenAt > end) return false
      const name = nameLen <= 16 ? String.fromCharCode(...bytes.subarray(nameAt, propsAt)) : ''
      if (NAME_NODES.has(name)) {
        let p = propsAt
        for (let n = 0; n < numProps && p < childrenAt; n++) {
          const type = String.fromCharCode(bytes[p]!)
          p += 1
          if (type === 'S' || type === 'R') {
            if (p + 4 > childrenAt) return false
            const size = view.getUint32(p, true)
            p += 4
            if (p + size > childrenAt) return false
            if (type === 'S') {
              let touched = false
              for (let k = p; k < p + size; k++)
                if (bytes[k] === 0x5c) {
                  bytes[k] = 0x2f
                  touched = true
                }
              if (touched) changed++
            }
            p += size
          } else if (ARRAYS.has(type)) {
            if (p + 12 > childrenAt) return false
            p += 12 + view.getUint32(p + 8, true)
          } else if (Object.hasOwn(FIXED, type)) p += FIXED[type]!
          else return false
        }
      }
      if (childrenAt < end && depth < MAX_DEPTH && !walk(childrenAt, end, depth + 1)) return false
      at = end
    }
    return true
  }
  walk(HEADER_BYTES, len, 0)
  return changed
}

export function revokeObjectUrls(urls: string[]): void {
  for (const u of urls.splice(0)) URL.revokeObjectURL(u)
}

/** Runs a synchronous `fn`, returning the object URLs it created. Nothing else can run in between. */
export function captureObjectUrls<T>(fn: () => T): { result: T; urls: string[] } {
  const urls: string[] = []
  const original = URL.createObjectURL
  URL.createObjectURL = (obj) => {
    const url = original.call(URL, obj)
    urls.push(url)
    return url
  }
  try {
    return { result: fn(), urls }
  } catch (e) {
    revokeObjectUrls(urls)
    throw e
  } finally {
    URL.createObjectURL = original
  }
}
