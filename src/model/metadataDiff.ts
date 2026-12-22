/**
 * The compare page's metadata table (top5 contract §3): the analyzers' output of two files, flattened to
 * "analyzer.key.path" rows with the changed ones marked. A plain module. The data comes from parsed user
 * files, so depth, row count and value length are all bounded.
 */
export interface MetaBlock {
  analyzer: string
  data: unknown
}

export interface DiffRow {
  key: string
  a: string | null
  b: string | null
  changed: boolean
}

export const MAX_DIFF_ROWS = 500
const MAX_DEPTH = 4
const MAX_VALUE = 200

const clip = (s: string) => (s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s)

interface Flat {
  /** The whole value, for comparing; the table shows it clipped. */
  full: string
}

function flatten(value: unknown, key: string, depth: number, out: Map<string, Flat>): void {
  // A little over the row limit, so the caller can tell that something was left out.
  if (out.size > MAX_DIFF_ROWS * 2) return
  if (value && typeof value === 'object' && !Array.isArray(value) && depth < MAX_DEPTH) {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length) {
      for (const [k, v] of entries) flatten(v, `${key}.${k}`, depth + 1, out)
      return
    }
  }
  out.set(key, { full: typeof value === 'string' ? value : (JSON.stringify(value) ?? '') })
}

function rowsOf(blocks: MetaBlock[]): Map<string, Flat> {
  const out = new Map<string, Flat>()
  for (const b of blocks) flatten(b.data ?? {}, b.analyzer, 0, out)
  return out
}

/** Changed rows first, then by key. `truncated` says rows were left out. */
export function diffMetadata(a: MetaBlock[], b: MetaBlock[]): { rows: DiffRow[]; changed: number; truncated: boolean } {
  const left = rowsOf(a)
  const right = rowsOf(b)
  const all: DiffRow[] = [...new Set([...left.keys(), ...right.keys()])].map((key) => {
    const x = left.get(key)
    const y = right.get(key)
    return { key, a: x ? clip(x.full) : null, b: y ? clip(y.full) : null, changed: x?.full !== y?.full }
  })
  all.sort((x, y) => Number(y.changed) - Number(x.changed) || x.key.localeCompare(y.key))
  return { rows: all.slice(0, MAX_DIFF_ROWS), changed: all.filter((r) => r.changed).length, truncated: all.length > MAX_DIFF_ROWS }
}
