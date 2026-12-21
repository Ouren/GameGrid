// Wavefront MTL scanner: material count, PBR material definitions, and texture file references.
// Plain-text, line based, unknown lines ignored. Texture option flags (-s, -o, -bm ...) are skipped.

import { decodeText, eachLine, isSpace, MESH_LIMITS } from './errors'

export type MtlMapSlot =
  | 'albedo'
  | 'normal'
  | 'roughness'
  | 'metallic'
  | 'emission'
  | 'opacity'
  | 'height'
  | 'ao'

export interface MtlMaterialDef {
  name: string
  diffuseColor?: [number, number, number]
  emissiveColor?: [number, number, number]
  opacity?: number
  roughness?: number
  metallic?: number
  ior?: number
  clearcoat?: number
  clearcoatRoughness?: number
  sheen?: number
  anisotropy?: number
  anisotropyRotation?: number
  transmission?: number
  maps?: Partial<Record<MtlMapSlot, string>>
}

export interface MtlScan {
  /** `newmtl` lines. */
  materials: number
  /** Distinct texture references, in file order, capped at MESH_LIMITS.names. */
  textures: string[]
  /** Parsed PBR material definitions, capped at 32. */
  materialDefs: MtlMaterialDef[]
}

const MAX_MATERIAL_DEFS = 32
const MAP_KEYWORDS = new Set(['bump', 'disp', 'decal', 'refl', 'norm'])
const MAP_SLOT_BY_KW: Readonly<Record<string, MtlMapSlot>> = {
  map_kd: 'albedo',
  map_bump: 'normal',
  bump: 'normal',
  norm: 'normal',
  map_kn: 'normal',
  map_pr: 'roughness',
  map_ns: 'roughness',
  map_pm: 'metallic',
  map_ke: 'emission',
  map_d: 'opacity',
  disp: 'height',
  map_disp: 'height',
  map_ao: 'ao',
  map_ka: 'ao',
}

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

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))

function parseNum(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

function parseRgb(tokens: string[]): [number, number, number] | undefined {
  const r = parseNum(tokens[1])
  if (r === undefined) return undefined
  const g = parseNum(tokens[2]) ?? r
  const b = parseNum(tokens[3]) ?? r
  return [clamp(r, 0, 4), clamp(g, 0, 4), clamp(b, 0, 4)]
}

export function scanMtl(bytes: Uint8Array): MtlScan {
  const out: MtlScan = { materials: 0, textures: [], materialDefs: [] }
  const seen = new Set<string>()
  let cur: MtlMaterialDef | null = null
  let hasExplicitPr = false

  eachLine(bytes, 'mtl', (line) => {
    const tokens = tokenize(line, 64)
    if (!tokens.length) return
    const kw = tokens[0]!.toLowerCase()

    if (kw === 'newmtl') {
      out.materials++
      hasExplicitPr = false
      const name = tokens.slice(1).join(' ').trim().slice(0, 120) || `Material_${out.materials}`
      if (out.materialDefs.length < MAX_MATERIAL_DEFS) {
        cur = { name }
        out.materialDefs.push(cur)
      } else {
        cur = null
      }
      return
    }

    if (kw.startsWith('map_') || MAP_KEYWORDS.has(kw)) {
      let i = 1
      while (i < tokens.length && tokens[i]!.startsWith('-')) {
        const args = OPTION_ARGS[tokens[i]!.toLowerCase()]
        i += 1 + (args ?? 0)
      }
      const name = tokens.slice(i).join(' ').trim()
      if (name) {
        const capped = name.slice(0, 1024)
        if (!seen.has(capped) && seen.size < MESH_LIMITS.names) {
          seen.add(capped)
          out.textures.push(capped)
        }
        const slot = MAP_SLOT_BY_KW[kw]
        if (cur && slot) {
          cur.maps ??= {}
          cur.maps[slot] ??= capped
        }
      }
      return
    }

    if (!cur) return

    if (kw === 'kd') {
      const rgb = parseRgb(tokens)
      if (rgb) cur.diffuseColor = rgb
    } else if (kw === 'ke') {
      const rgb = parseRgb(tokens)
      if (rgb) cur.emissiveColor = rgb
    } else if (kw === 'd') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.opacity = clamp(v, 0, 1)
    } else if (kw === 'tr') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.opacity = clamp(1 - v, 0, 1)
    } else if (kw === 'pr') {
      const v = parseNum(tokens[1])
      if (v !== undefined) {
        cur.roughness = clamp(v, 0, 1)
        hasExplicitPr = true
      }
    } else if (kw === 'ns' && !hasExplicitPr) {
      const v = parseNum(tokens[1])
      if (v !== undefined && v >= 0) cur.roughness = clamp(Math.sqrt(2 / (v + 2)), 0.04, 1)
    } else if (kw === 'pm') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.metallic = clamp(v, 0, 1)
    } else if (kw === 'ni') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.ior = clamp(v, 1, 2.333)
    } else if (kw === 'pc') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.clearcoat = clamp(v, 0, 1)
    } else if (kw === 'pcr') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.clearcoatRoughness = clamp(v, 0, 1)
    } else if (kw === 'ps') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.sheen = clamp(v, 0, 1)
    } else if (kw === 'aniso') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.anisotropy = clamp(Math.abs(v), 0, 1)
    } else if (kw === 'anisor') {
      const v = parseNum(tokens[1])
      if (v !== undefined) cur.anisotropyRotation = v * Math.PI * 2
    } else if (kw === 'tf') {
      const rgb = parseRgb(tokens)
      if (rgb) {
        const avg = (rgb[0] + rgb[1] + rgb[2]) / 3
        if (avg < 0.99) cur.transmission = clamp(1 - avg, 0, 1)
      }
    }
  })

  for (const def of out.materialDefs) {
    if (def.transmission === undefined && def.ior !== undefined && def.ior > 1.05 && def.opacity !== undefined && def.opacity < 0.99) {
      def.transmission = clamp(1 - def.opacity, 0, 1)
    }
  }

  return out
}

function tokenize(line: Uint8Array, max: number): string[] {
  const out: string[] = []
  let p = 0
  const n = line.length
  while (p < n && out.length < max) {
    while (p < n && isSpace(line[p]!)) p++
    if (p >= n) break
    if (line[p] === 0x23) break // comment
    const s = p
    while (p < n && !isSpace(line[p]!)) p++
    out.push(decodeText(line.subarray(s, Math.min(p, s + 1024))))
  }
  return out
}
