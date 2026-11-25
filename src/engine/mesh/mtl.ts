// Wavefront MTL scanner: material count and texture file references. Plain-text, line based,
// unknown lines ignored. Texture option flags (-s, -o, -bm ...) are skipped; the file name is the rest.

import { decodeText, eachLine, isSpace, MESH_LIMITS } from './errors'

export interface MtlScan {
  /** `newmtl` lines. */
  materials: number
  /** Distinct texture references, in file order, capped at MESH_LIMITS.names. */
  textures: string[]
}

const MAP_KEYWORDS = new Set(['bump', 'disp', 'decal', 'refl', 'norm'])
/** Option flags and how many arguments follow each. */
const OPTION_ARGS: Record<string, number> = {
  '-blendu': 1,
  '-blendv': 1,
  '-boost': 1,
  '-mm': 2,
  '-o': 3,
  '-s': 3,
  '-t': 3,
  '-texres': 1,
  '-clamp': 1,
  '-bm': 1,
  '-imfchan': 1,
  '-type': 1,
  '-cc': 1,
}

export function scanMtl(bytes: Uint8Array): MtlScan {
  const out: MtlScan = { materials: 0, textures: [] }
  const seen = new Set<string>()
  eachLine(bytes, 'mtl', (line) => {
    const tokens = tokenize(line, 64)
    if (!tokens.length) return
    const kw = tokens[0].toLowerCase()
    if (kw === 'newmtl') out.materials++
    else if (kw.startsWith('map_') || MAP_KEYWORDS.has(kw)) {
      let i = 1
      while (i < tokens.length && tokens[i].startsWith('-')) {
        const args = OPTION_ARGS[tokens[i].toLowerCase()]
        i += 1 + (args ?? 0)
      }
      const name = tokens.slice(i).join(' ').trim()
      if (name && !seen.has(name) && seen.size < MESH_LIMITS.names) {
        seen.add(name)
        out.textures.push(name.slice(0, 1024))
      }
    }
  })
  return out
}

function tokenize(line: Uint8Array, max: number): string[] {
  const out: string[] = []
  let p = 0
  const n = line.length
  while (p < n && out.length < max) {
    while (p < n && isSpace(line[p])) p++
    if (p >= n) break
    if (line[p] === 0x23) break // comment
    const s = p
    while (p < n && !isSpace(line[p])) p++
    out.push(decodeText(line.subarray(s, Math.min(p, s + 1024))))
  }
  return out
}
