/**
 * The facts card for Godot scenes, resources and import records (docs/engines/godot.md): a stored
 * `godot` or `godot-sidecar` result in plain words. A plain module. The data is read from the database
 * and came from a user's file, so every value is checked, capped and shown as text only; anything
 * unrecognised gives null and is shown as data.
 */
export interface GodotFacts {
  title: 'Godot scene' | 'Godot resource' | 'Godot import record'
  rows: { label: string; value: string }[]
  /** The most common node types, "Type x n". */
  nodeTypes: string[]
  warnings: string[]
}

type Raw = Record<string, unknown>

const MAX_TEXT = 200
const MAX_TYPES = 8
const isRaw = (v: unknown): v is Raw => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const num = (n: number) => n.toLocaleString('en-US')
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
/** A short, single-line string, or null. */
const text = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const clean = v.slice(0, MAX_TEXT * 2).replace(CONTROL, '')
  return clean ? (clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}...` : clean) : null
}

function nodeTypesOf(v: unknown): string[] {
  if (!isRaw(v)) return []
  const out: { type: string; n: number }[] = []
  let seen = 0
  for (const key of Object.keys(v)) {
    if (++seen > 600) break
    const n = count(v[key])
    const type = text(key)
    if (n && type) out.push({ type, n })
  }
  return out
    .sort((a, b) => b.n - a.n || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .slice(0, MAX_TYPES)
    .map((t) => `${t.type} x ${num(t.n)}`)
}

function godotDataFacts(d: Raw): GodotFacts | null {
  if (d.kind !== 'scene' && d.kind !== 'resource') return null
  const scene = d.kind === 'scene'
  const rows: GodotFacts['rows'] = []
  const rootType = text(d.rootType)
  if (scene) {
    if (d.rootInstancesScene === true) rows.push({ label: 'Root', value: 'Inherited scene' })
    else if (rootType) rows.push({ label: 'Root node type', value: rootType })
    const nodes = count(d.nodeCount)
    if (nodes !== null) rows.push({ label: 'Nodes', value: num(nodes) })
  }
  const resourceType = text(d.resourceType)
  if (resourceType) rows.push({ label: 'Resource type', value: resourceType })
  const uid = text(d.uid)
  if (uid) rows.push({ label: 'Godot uid', value: uid })
  const format = count(d.format)
  if (format !== null) rows.push({ label: 'File format', value: String(format) })
  const skipped = count(d.embeddedCodeSkipped)
  if (skipped) rows.push({ label: 'Embedded scripts or shaders skipped', value: `${num(skipped)} (never read or shown)` })
  const warnings: string[] = []
  if (Array.isArray(d.mapNodes) && d.mapNodes.length) rows.push({ label: 'Map nodes', value: num(Math.min(d.mapNodes.length, 100000)) })
  if (d.truncated === true) warnings.push('Some long lists or text were shortened.')
  const rejected = count(d.rejectedReferences)
  if (rejected) warnings.push(`${num(rejected)} ${rejected === 1 ? 'reference was' : 'references were'} not kept: the name has hidden or unsafe characters.`)
  return { title: scene ? 'Godot scene' : 'Godot resource', rows, nodeTypes: scene ? nodeTypesOf(d.nodeTypes) : [], warnings }
}

function sidecarFacts(d: Raw): GodotFacts | null {
  if (d.kind !== 'import') return null
  const rows: GodotFacts['rows'] = []
  for (const [label, key] of [['Importer', 'importer'], ['Type', 'type'], ['Godot uid', 'uid'], ['Source', 'sourceFile']] as const) {
    const v = text(d[key])
    if (v) rows.push({ label, value: v })
  }
  if (!rows.length) return null
  return { title: 'Godot import record', rows, nodeTypes: [], warnings: d.truncated === true ? ['Some long text was shortened.'] : [] }
}

/** The card for one analyzer's stored result, or null to show it as data. */
export function godotFacts(analyzer: string, data: unknown): GodotFacts | null {
  if (!isRaw(data)) return null
  if (analyzer === 'godot') return godotDataFacts(data)
  if (analyzer === 'godot-sidecar') return sidecarFacts(data)
  return null
}
