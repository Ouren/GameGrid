/**
 * FuncGodot map and scene links (docs/engines/quake.md §2.9), the pure part: which strings of a
 * Godot file may be stored or followed, a map's `.map.import` file, and whether a stored scene row
 * names a map. Pure TypeScript, safe in a browser. Every input is untrusted; every check is linear.
 */
import { LIMITS } from '../limits'

/** The stored godot rows that can answer: older ones never recorded map properties. */
export const FUNC_GODOT_ROW_VERSION = 2
/** Most map nodes stored per scene. */
export const MAX_MAP_NODES = 100
/** A `.map.import` is a few lines; a longer one is not read. */
export const MAP_IMPORT_MAX_BYTES = 64 * 1024
const IMPORTER = 'func_godot.map'

const RES = 'res://'
const UID = /^uid:\/\/[A-Za-z0-9]{1,32}$/
/** Control characters, a backslash, or ':' (a drive letter or another scheme). */
const BAD_IN_RES = /[\u0000-\u001f\u007f-\u009f\\:]/

export const isGodotUid = (value: string): boolean => UID.test(value)

/** A `res://` path that stays inside its project. Only a directory may be the project folder itself. */
export function isResPath(value: string, options: { directory?: boolean } = {}): boolean {
  if (value.length > LIMITS.storedString || !value.startsWith(RES)) return false
  const rest = value.slice(RES.length)
  if (rest === '') return options.directory === true
  return !BAD_IN_RES.test(rest) && !rest.startsWith('/') && !rest.split('/').includes('..')
}

/** What a property that names a file may hold. */
export const isMapFileRef = (value: string): boolean => isGodotUid(value) || isResPath(value)

/** The names along a `res://` path, as written. A `res://` path is never percent-encoded. */
export const resSegments = (path: string): string[] => path.slice(RES.length).split('/').filter((s) => s !== '' && s !== '.')

/**
 * A literal file path as a FileAccess reference: FileAccess percent-decodes once and refuses a bare
 * '?' or '#', so those three are encoded and come out as they were.
 */
export const literalRef = (path: string): string => path.replace(/%/g, '%25').replace(/\?/g, '%3F').replace(/#/g, '%23')

export type MapImport = { kind: 'func-godot'; uid: string | null } | { kind: 'not-func-godot' } | { kind: 'too-large' }

const quoted = (raw: string): string | null => {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return null
  const inner = raw.slice(1, -1)
  return inner.includes('"') || inner.includes('\\') ? null : inner
}

/**
 * Godot's import file beside a map: INI-like. Only `importer` and `uid` of the first `[remap]`
 * section count, the last of each. Never throws. `length` is checked in characters, which are at
 * most the bytes they were decoded from.
 */
export function parseMapImport(text: string): MapImport {
  if (text.length > MAP_IMPORT_MAX_BYTES) return { kind: 'too-large' }
  let inRemap = false
  let importer: string | null = null
  let uid: string | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim() // a byte order mark counts as white space here
    if (line.startsWith('[') && line.endsWith(']')) {
      if (inRemap) break
      inRemap = line === '[remap]'
      continue
    }
    const eq = inRemap ? line.indexOf('=') : -1
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    if (key === 'importer') importer = quoted(line.slice(eq + 1).trim())
    else if (key === 'uid') uid = quoted(line.slice(eq + 1).trim())
  }
  if (importer !== IMPORTER) return { kind: 'not-func-godot' }
  return { kind: 'func-godot', uid: uid !== null && isGodotUid(uid) ? uid : null }
}

/** What a map can be called by. `resPath` is relative to the map's own Godot project. */
export interface FuncGodotMapIdentity {
  uid: string | null
  resPath: string | null
}

/** The parts of a stored `godot` row that matter. `data` is read as untrusted JSON. */
export interface FuncGodotSceneRow {
  analyzerVersion: number
  error?: string | null
  data?: unknown
}

export interface FuncGodotMatchedNode {
  name: string
  matchedBy: 'global_map_file' | 'local_map_file'
  /** The node names a settings resource, found or not: then no other settings may stand in. */
  settingsNamed: boolean
  settingsPath?: string
  /** As found when the scene was analyzed: check it again before use. */
  settingsFileRecordId?: string | number
}

export type FuncGodotSceneMatch =
  /** The row cannot answer. This is not "no link". */
  | { state: 'unknown' }
  /** `incomplete`: a node of this scene might build the map too, but what it names was not kept. */
  | { state: 'known'; nodes: FuncGodotMatchedNode[]; incomplete: boolean }

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const resKey = (path: string): string => resSegments(path).join('/').normalize('NFC')

function names(map: FuncGodotMapIdentity, ref: unknown): boolean {
  if (typeof ref !== 'string') return false
  if (map.uid !== null && ref === map.uid) return true
  return map.resPath !== null && ref.startsWith(RES) && resKey(ref) === resKey(map.resPath)
}

function matched(node: Record<string, unknown>, matchedBy: 'global_map_file' | 'local_map_file'): FuncGodotMatchedNode {
  const unresolved = node.settingsUnresolved === true
  const path = typeof node.settingsPath === 'string' ? node.settingsPath : undefined
  const id = node.settingsFileRecordId
  const out: FuncGodotMatchedNode = {
    name: typeof node.name === 'string' ? node.name : '',
    matchedBy,
    settingsNamed: unresolved || path !== undefined || (id !== undefined && id !== null),
  }
  if (path !== undefined) out.settingsPath = path
  if (!unresolved && path !== undefined && (typeof id === 'string' || typeof id === 'number')) out.settingsFileRecordId = id
  return out
}

/**
 * Whether the scene of this row builds the map. A kept `global_map_file` overrides the local one;
 * a rejected one (or any dropped value) means the local one cannot be trusted. Node names never count.
 */
export function matchSceneRow(map: FuncGodotMapIdentity, row: FuncGodotSceneRow): FuncGodotSceneMatch {
  const data = record(row.data)
  if (row.error || !(row.analyzerVersion >= FUNC_GODOT_ROW_VERSION) || !data) return { state: 'unknown' }
  const list: unknown[] = Array.isArray(data.mapNodes) ? data.mapNodes : []
  // A full list in a cut row: there may have been more map nodes.
  let incomplete = data.truncated === true && list.length >= MAX_MAP_NODES
  const nodes: FuncGodotMatchedNode[] = []
  // Without the map's uid, a reference by uid can be neither this map nor another.
  const uncomparable = (ref: unknown): boolean => map.uid === null && typeof ref === 'string' && ref.startsWith('uid://')
  for (const item of list.slice(0, MAX_MAP_NODES)) {
    const node = record(item)
    if (!node) continue
    if (typeof node.globalMapFile === 'string') {
      if (names(map, node.globalMapFile)) nodes.push(matched(node, 'global_map_file'))
      else incomplete ||= uncomparable(node.globalMapFile)
    } else if (node.globalOverride === true || node.unusable === true) incomplete = true
    else if (names(map, node.localMapFile)) nodes.push(matched(node, 'local_map_file'))
    else incomplete ||= uncomparable(node.localMapFile)
  }
  return { state: 'known', nodes, incomplete }
}
