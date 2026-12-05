// COLLADA (.dae) scanner: our own small XML tokenizer (plain-text geometry, no code files involved).
// Counts, names and bounds only; it never builds geometry. Input is untrusted: entities are never
// expanded (a DOCTYPE is skipped whole), nesting depth and tag length are capped, and every count
// read from the file is checked against the data that is actually there before it is used.

import { MESH_LIMITS, MeshParseError } from './errors'

export interface DaeScan {
  /** The `version` of the root element: "1.4.1", "1.5.0". */
  version: string | null
  authoringTool: string | null
  upAxis: 'X_UP' | 'Y_UP' | 'Z_UP' | null
  /** `<unit meter="0.01" name="centimeter">` of the root asset. */
  unit: { meter: number; name: string | null } | null
  geometries: number
  meshes: number
  /** Primitive elements (`triangles`, `polylist`, `polygons`, `tristrips`, `trifans`, `lines`, `linestrips`). */
  primitives: number
  /** Positions of every mesh, counted once per geometry (instances are not multiplied). */
  vertices: number
  /** Triangles of every face primitive; polygons count n - 2. Lines count none. */
  triangles: number
  materials: number
  /** Material names (or ids), file order, at most MESH_LIMITS.names. */
  materialNames: string[]
  effects: number
  /** Image references as written (`init_from`), distinct, file order, at most MESH_LIMITS.names. */
  images: string[]
  /** Images whose pixels are inside the file (`<hex>` data), not referenced. */
  embeddedImages: number
  controllers: number
  skins: number
  morphs: number
  morphTargets: number
  /** Nodes of type JOINT. */
  joints: number
  nodes: number
  /** Top-level `<animation>` elements in `library_animations`. */
  animations: number
  /** Animation channels (one per animated target). */
  channels: number
  /** `animation_clip` names (or ids), at most MESH_LIMITS.names. */
  clips: string[]
  cameras: number
  lights: number
  /** Min/max of every mesh's positions, in the file's own units and axes; null when there are none. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
}

export const DAE_LIMITS = {
  /** Deepest element nesting accepted. */
  depth: 256,
  /** Longest start tag (name and attributes). */
  tagBytes: 1024 * 1024,
} as const

interface Frame {
  name: string
  /** Where this element's text starts (after its start tag). */
  textStart: number
  children: number
  /** Which handler state this frame owns, if any. */
  id?: string
}

interface FloatArray {
  count: number
  start: number
  end: number
}
interface Accessor {
  source: string
  count: number
  stride: number
  offset: number
}
type PrimKind = 'triangles' | 'polylist' | 'polygons' | 'tristrips' | 'trifans' | 'lines' | 'linestrips'
const PRIMS = new Set<string>(['triangles', 'polylist', 'polygons', 'tristrips', 'trifans', 'lines', 'linestrips'])

const fail = (reason: string, offset?: number): never => {
  throw new MeshParseError('dae', reason, offset)
}

const localName = (qname: string): string => {
  const colon = qname.indexOf(':')
  return colon >= 0 ? qname.slice(colon + 1) : qname
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
/** The five predefined entities and numeric references. Anything else is left as written: never expanded. */
function decodeEntities(t: string): string {
  if (!t.includes('&')) return t
  return t.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
    }
    return ENTITIES[e.toLowerCase()] ?? all
  })
}

const ATTR = /([A-Za-z_:][-\w.:]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
function parseAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  ATTR.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR.exec(tag))) out[localName(m[1])] = decodeEntities(m[2] ?? m[3] ?? '')
  return out
}

const intAttr = (v: string | undefined): number => {
  if (v === undefined || !/^\s*\d{1,10}\s*$/.test(v)) return 0
  return Math.min(Number(v), 2 ** 31 - 1)
}
const ref = (v: string | undefined): string => (v ?? '').replace(/^#/, '')

const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d
/** Calls `fn` for each whitespace-separated token of s[start, end) until it returns false. Returns the count seen. */
function eachToken(s: string, start: number, end: number, fn?: (t: string, i: number) => boolean | void): number {
  let i = start
  let n = 0
  while (i < end) {
    while (i < end && isWs(s.charCodeAt(i))) i++
    if (i >= end) break
    let j = i
    while (j < end && !isWs(s.charCodeAt(j))) j++
    if (fn && fn(s.slice(i, j), n) === false) return n + 1
    n++
    i = j
  }
  return n
}

function decode(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  return new TextDecoder('utf-8').decode(bytes)
}

export function scanDae(bytes: Uint8Array): DaeScan {
  const s = decode(bytes)
  const n = s.length
  const out: DaeScan = {
    version: null,
    authoringTool: null,
    upAxis: null,
    unit: null,
    geometries: 0,
    meshes: 0,
    primitives: 0,
    vertices: 0,
    triangles: 0,
    materials: 0,
    materialNames: [],
    effects: 0,
    images: [],
    embeddedImages: 0,
    controllers: 0,
    skins: 0,
    morphs: 0,
    morphTargets: 0,
    joints: 0,
    nodes: 0,
    animations: 0,
    channels: 0,
    clips: [],
    cameras: 0,
    lights: 0,
    bounds: null,
  }

  const stack: Frame[] = []
  const floatArrays = new Map<string, FloatArray>()
  const accessors = new Map<string, Accessor>() // by <source> id
  const idrefCounts = new Map<string, number>() // by <source> id (morph targets)
  const positionSources: string[] = []
  const seenImages = new Set<string>()
  let rootSeen = false
  let source: string | null = null // id of the <source> being read
  let prim: { kind: PrimKind; stride: number; count: number } | null = null

  const parent = (k = 1): string | undefined => stack[stack.length - k]?.name
  const inRootAsset = () => parent() === 'asset' && parent(2) === 'COLLADA'
  const pushName = (list: string[], name: string | undefined) => {
    if (name && list.length < MESH_LIMITS.names) list.push(name.slice(0, 200))
  }

  const open = (name: string, a: Record<string, string>, at: number) => {
    if (!rootSeen) {
      if (name !== 'COLLADA') fail('not a COLLADA document', at)
      rootSeen = true
      out.version = a.version ?? null
      return
    }
    const p = parent()
    switch (name) {
      case 'unit':
        if (inRootAsset()) {
          const meter = Number(a.meter)
          out.unit = { meter: Number.isFinite(meter) && meter > 0 ? meter : 1, name: a.name ?? null }
        }
        break
      case 'geometry':
        out.geometries++
        break
      case 'mesh':
        if (p === 'geometry') out.meshes++
        break
      case 'source':
        source = a.id ?? null
        break
      case 'accessor':
        if (source && p === 'technique_common') {
          accessors.set(source, { source: ref(a.source), count: intAttr(a.count), stride: intAttr(a.stride) || 1, offset: intAttr(a.offset) })
        }
        break
      case 'input':
        if (p === 'vertices' && a.semantic === 'POSITION') positionSources.push(ref(a.source))
        else if (prim && PRIMS.has(p ?? '')) prim.stride = Math.max(prim.stride, intAttr(a.offset) + 1)
        else if (p === 'targets' && parent(2) === 'morph' && a.semantic === 'MORPH_TARGET') out.morphTargets += idrefCounts.get(ref(a.source)) ?? 0
        break
      case 'material':
        if (p === 'library_materials') {
          out.materials++
          pushName(out.materialNames, a.name || a.id)
        }
        break
      case 'effect':
        if (p === 'library_effects') out.effects++
        break
      case 'hex':
        if (p === 'init_from' && parent(2) === 'image') out.embeddedImages++
        break
      case 'controller':
        out.controllers++
        break
      case 'skin':
        out.skins++
        break
      case 'morph':
        out.morphs++
        break
      case 'IDREF_array':
        if (source) idrefCounts.set(source, intAttr(a.count))
        break
      case 'node':
        out.nodes++
        if (a.type === 'JOINT') out.joints++
        break
      case 'animation':
        if (p === 'library_animations') out.animations++
        break
      case 'channel':
        out.channels++
        break
      case 'animation_clip':
        pushName(out.clips, a.name || a.id)
        break
      case 'camera':
        if (p === 'library_cameras') out.cameras++
        break
      case 'light':
        if (p === 'library_lights') out.lights++
        break
      default:
        if (PRIMS.has(name) && p === 'mesh') {
          out.primitives++
          prim = { kind: name as PrimKind, stride: 0, count: intAttr(a.count) }
        }
    }
  }

  const addImage = (raw: string) => {
    const t = decodeEntities(raw).trim()
    if (!t || seenImages.has(t) || seenImages.size >= MESH_LIMITS.names) return
    seenImages.add(t)
    pushName(out.images, t)
  }

  const close = (f: Frame, a: Record<string, string> | undefined, textEnd: number) => {
    const p = parent() // the closed frame is already popped
    switch (f.name) {
      case 'float_array':
        if (f.id) floatArrays.set(f.id, { count: intAttr(a?.count), start: f.textStart, end: textEnd })
        break
      case 'source':
        source = null
        break
      case 'p':
        if (prim && f.children === 0) {
          const per = Math.max(prim.stride, 1)
          if (prim.kind === 'triangles') {
            // The declared count, but never more than the indices there are.
            out.triangles += Math.min(prim.count, Math.floor(eachToken(s, f.textStart, textEnd) / (3 * per)))
          } else if (prim.kind === 'polygons' || prim.kind === 'tristrips' || prim.kind === 'trifans') {
            out.triangles += Math.max(Math.floor(eachToken(s, f.textStart, textEnd) / per) - 2, 0)
          }
        }
        break
      case 'vcount':
        if (prim?.kind === 'polylist' && f.children === 0) {
          eachToken(s, f.textStart, textEnd, (t) => {
            const v = Number(t)
            if (Number.isInteger(v) && v > 2) out.triangles += v - 2
          })
        }
        break
      case 'up_axis':
        if (p === 'asset' && parent(2) === 'COLLADA' && f.children === 0) {
          const t = s.slice(f.textStart, textEnd).trim()
          if (t === 'X_UP' || t === 'Y_UP' || t === 'Z_UP') out.upAxis = t
        }
        break
      case 'authoring_tool':
        if (!out.authoringTool && f.children === 0) out.authoringTool = decodeEntities(s.slice(f.textStart, Math.min(textEnd, f.textStart + 400)).trim()).slice(0, 200) || null
        break
      case 'init_from':
        if (p === 'image' && f.children === 0) addImage(s.slice(f.textStart, Math.min(textEnd, f.textStart + 4096)))
        break
      case 'ref':
        if (p === 'init_from' && parent(2) === 'image' && f.children === 0) addImage(s.slice(f.textStart, Math.min(textEnd, f.textStart + 4096)))
        break
      default:
        if (PRIMS.has(f.name)) prim = null
    }
  }

  // Attributes kept for the frames that need them at close time (only float_array).
  const frameAttrs = new WeakMap<Frame, Record<string, string>>()

  let i = 0
  while (i < n) {
    const lt = s.indexOf('<', i)
    if (lt < 0) break
    const c = s.charCodeAt(lt + 1)
    if (c === 0x21 /* ! */) {
      if (s.startsWith('!--', lt + 1)) {
        const e = s.indexOf('-->', lt + 4)
        if (e < 0) fail('a comment is not closed', lt)
        i = e + 3
      } else if (s.startsWith('![CDATA[', lt + 1)) {
        const e = s.indexOf(']]>', lt + 9)
        if (e < 0) fail('a CDATA section is not closed', lt)
        i = e + 3
      } else {
        // <!DOCTYPE ...> with an optional [internal subset]: skipped whole, never interpreted.
        let j = lt + 2
        let depth = 0
        for (; j < n; j++) {
          const ch = s.charCodeAt(j)
          if (ch === 0x5b) depth++
          else if (ch === 0x5d) depth--
          else if (ch === 0x3e && depth <= 0) break
        }
        if (j >= n) fail('a declaration is not closed', lt)
        i = j + 1
      }
      continue
    }
    if (c === 0x3f /* ? */) {
      const e = s.indexOf('?>', lt + 2)
      if (e < 0) fail('a processing instruction is not closed', lt)
      i = e + 2
      continue
    }
    if (c === 0x2f /* / */) {
      const gt = s.indexOf('>', lt + 2)
      if (gt < 0) fail('an end tag is not closed', lt)
      const name = localName(s.slice(lt + 2, gt).trim())
      // Tolerant: close up to the matching element; a stray end tag is ignored.
      let k = stack.length - 1
      while (k >= 0 && stack[k].name !== name) k--
      if (k >= 0) {
        while (stack.length > k) {
          const f = stack.pop()!
          close(f, frameAttrs.get(f), lt)
        }
      }
      i = gt + 1
      continue
    }
    // A start tag: find its end outside quotes.
    let j = lt + 1
    let quote = 0
    for (; j < n; j++) {
      const ch = s.charCodeAt(j)
      if (quote) {
        if (ch === quote) quote = 0
      } else if (ch === 0x22 || ch === 0x27) quote = ch
      else if (ch === 0x3e) break
      if (j - lt > DAE_LIMITS.tagBytes) fail('a tag is too long', lt)
    }
    if (j >= n) fail('a tag is not closed', lt)
    const selfClosing = s.charCodeAt(j - 1) === 0x2f
    const body = s.slice(lt + 1, selfClosing ? j - 1 : j)
    const nameEnd = body.search(/[\s/]|$/)
    const name = localName(body.slice(0, nameEnd))
    if (!name) fail('a tag has no name', lt)
    const attrs = parseAttrs(body.slice(nameEnd))
    if (stack.length) stack[stack.length - 1].children++
    open(name, attrs, lt)
    const frame: Frame = { name, textStart: j + 1, children: 0 }
    if (name === 'float_array') {
      frame.id = attrs.id
      frameAttrs.set(frame, attrs)
    }
    if (selfClosing) close(frame, attrs, j + 1)
    else {
      if (stack.length >= DAE_LIMITS.depth) fail('elements are nested too deeply', lt)
      stack.push(frame)
    }
    i = j + 1
  }
  if (!rootSeen) fail('not a COLLADA document')

  // Positions: each <vertices> POSITION source, through its accessor, into its float array.
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const id of new Set(positionSources)) {
    const acc = accessors.get(id)
    const arr = acc ? floatArrays.get(acc.source) : undefined
    if (!acc || !arr) continue
    const comps = Math.min(acc.stride, 3)
    // Only as many points as the array really holds.
    const have = eachToken(s, arr.start, arr.end)
    const count = Math.min(acc.count, Math.max(0, Math.floor((have - acc.offset - comps) / acc.stride) + 1))
    if (count <= 0) continue
    out.vertices += count
    const last = acc.offset + (count - 1) * acc.stride + comps
    eachToken(s, arr.start, arr.end, (t, k) => {
      if (k >= last) return false
      const rel = k - acc.offset
      if (rel < 0) return
      const comp = rel % acc.stride
      if (comp >= comps) return
      const v = Number(t)
      if (!Number.isFinite(v)) return
      if (v < min[comp]) min[comp] = v
      if (v > max[comp]) max[comp] = v
    })
  }
  if (min.every(Number.isFinite) && max.every(Number.isFinite)) out.bounds = { min, max }
  return out
}
