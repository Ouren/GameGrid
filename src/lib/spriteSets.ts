/**
 * View-level grouping of loose image sequences and named sprite strips/sheets into expandable
 * sprite sets in the Files browser (like src/lib/engineFiles.ts: pure, names and locations only,
 * never opens a file and never writes to disk). GameMaker sprites' own GUID frame images stay
 * folded by engineFiles.ts and are never re-grouped here.
 */

export interface SpriteSetFile {
  id: number
  sourceId: string
  relPath: string
  name: string
  ext: string
  status: string
  size: number
  mtimeMs: number
}

export interface SpriteSetSummary {
  /** Stable view-level key for expand/collapse state. */
  key: string
  kind: 'sequence' | 'strip' | 'sheet'
  /** Human-readable name (e.g. "hero_run"). */
  label: string
  /** Number of frames in the sequence or strip/sheet. */
  frameCount: number
  /** Ordered file IDs belonging to this set (1 for strip/sheet, >= 2 for sequence). */
  memberIds: number[]
  /** Grid slicing dimensions for a single-file named strip or sheet. */
  grid?: { cols: number; rows: number }
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tga'])
const GUID_STEM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_SET_FRAMES = 1024
const MAX_GRID_SIDE = 64
const MAX_STRIP_FRAMES = 256

const extOf = (name: string, ext?: string): string => {
  const e = (ext ?? '').replace(/^\./, '').toLowerCase()
  if (e) return e
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const stemOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

const dirOf = (relPath: string): string => {
  const i = relPath.lastIndexOf('/')
  return i < 0 ? '' : relPath.slice(0, i)
}

/**
 * Detects a single-file named sprite strip or grid sheet from its filename:
 *  - Strips: `hero_run_strip8.png`, `coin-strip12.png`, `fx_strip_6.webp`
 *  - Grid sheets: `slime_4x2_sheet.png`, `hero_sheet_4x2.png`, `walk_grid_8x1.png`, `fx_frames_4x4.png`, `boss_spritesheet_6x2.png`
 * Requires an explicit `strip`/`sheet`/`spritesheet`/`grid`/`frames`/`anim` marker so pixel sizes
 * like `wall_512x512.png` are never misclassified as sprite sheets.
 */
export function parseNamedStripOrSheet(
  fileName: string,
  extHint?: string,
): { label: string; kind: 'strip' | 'sheet'; cols: number; rows: number; frameCount: number } | null {
  const ext = extOf(fileName, extHint)
  if (!IMAGE_EXTS.has(ext)) return null
  const stem = stemOf(fileName)
  if (!stem || GUID_STEM.test(stem)) return null

  // Named horizontal strip: <base>[_- ]strip[_-]?<N>
  const stripMatch = /^(.+?)[_.\- ]strip[_.\-]?(\d{1,3})$/i.exec(stem)
  if (stripMatch) {
    const base = stripMatch[1]!.trim()
    const cols = Number(stripMatch[2])
    if (base && Number.isInteger(cols) && cols >= 2 && cols <= MAX_STRIP_FRAMES) {
      return { label: base, kind: 'strip', cols, rows: 1, frameCount: cols }
    }
  }

  // Named grid sheet: <base>[_-](sheet|spritesheet|grid|frames|anim)[_-]?<C>x<R> OR <base>[_-]<C>x<R>[_-](sheet|spritesheet|grid|frames|anim)
  const sheetA = /^(.+?)[_.\- ](?:sprite)?(?:sheet|grid|frames|anim)[_.\-]?(\d{1,2})x(\d{1,2})$/i.exec(stem)
  const sheetB = /^(.+?)[_.\- ](\d{1,2})x(\d{1,2})[_.\- ](?:sprite)?(?:sheet|grid|frames|anim)$/i.exec(stem)
  const m = sheetA ?? sheetB
  if (m) {
    const base = m[1]!.trim()
    const cols = Number(m[2])
    const rows = Number(m[3])
    const frameCount = cols * rows
    if (base && cols >= 1 && rows >= 1 && cols <= MAX_GRID_SIDE && rows <= MAX_GRID_SIDE && frameCount >= 2 && frameCount <= MAX_STRIP_FRAMES) {
      return { label: base, kind: 'sheet', cols, rows, frameCount }
    }
  }

  return null
}

/**
 * Parses a numbered loose image filename such as `hero_run_01.png`, `hero_run-1.png`, `walk01.png`,
 * or `idle.0004.webp`. Excludes GUIDs, versioned names (`_v1`), scale suffixes (`@2x`), and
 * dimension suffixes (`16x16`).
 */
export function parseSequenceName(
  fileName: string,
  extHint?: string,
): { base: string; sep: string; index: number; ext: string } | null {
  const ext = extOf(fileName, extHint)
  if (!IMAGE_EXTS.has(ext)) return null
  const stem = stemOf(fileName)
  if (!stem || GUID_STEM.test(stem)) return null
  if (parseNamedStripOrSheet(fileName, ext)) return null

  const m = /^(.+?)([_.\- ]?)(\d{1,6})$/.exec(stem)
  if (!m) return null
  const base = m[1]!
  const sep = m[2]!
  const digits = m[3]!

  // Must contain at least one letter so pure timestamps/numbers aren't grouped blindly.
  if (!/[a-zA-Z]/.test(base)) return null
  // Do not treat version suffixes (hero_v1, hero-v2), scale markers (@2x), or dimensions (tile_16x16) as frames.
  if (/(?:^|[_.\- ])v$/i.test(base)) return null
  if (/\d+x$/i.test(base) || base.endsWith('@')) return null
  // Trailing separator inside base means the real separator was doubled; normalize cleanly.
  if (/[_.\- ]$/.test(base) && sep === '') return null

  const index = Number.parseInt(digits, 10)
  if (!Number.isSafeInteger(index)) return null
  return { base, sep, index, ext }
}

export interface GroupedSpriteRow<T extends SpriteSetFile> {
  row: T
  spriteSet?: SpriteSetSummary
  /** Present on expanded child frame rows: the key of their parent sprite set. */
  spriteSetChildOf?: string
}

/**
 * View-level grouping over an already-filtered, already-sorted list of file rows.
 * - Multi-file sequences (>= 2 frames in the same folder with matching base/separator/extension)
 *   collapse into one representative row (with summed size, latest mtime, and `spriteSet`), or
 *   expand inline when `opts.expanded` contains their set key.
 * - Single-file named strips/sheets stay one row with `spriteSet` attached (`grid: { cols, rows }`).
 * - Everything else passes through untouched in its original order.
 */
export function groupSpriteSets<T extends SpriteSetFile>(
  rows: readonly T[],
  opts: { expanded?: ReadonlySet<string> } = {},
): {
  rows: (T & { spriteSet?: SpriteSetSummary; spriteSetChildOf?: string })[]
  collapsedCount: number
  setsByKey: Map<string, SpriteSetSummary>
} {
  const expanded = opts.expanded ?? new Set<string>()

  // 1. Collect candidate sequences by (sourceId, dir, baseLower, sep, ext).
  interface SeqBucket {
    key: string
    label: string
    members: { row: T; index: number }[]
  }
  const buckets = new Map<string, SeqBucket>()
  const rowToBucket = new Map<number, string>()

  for (const r of rows) {
    if (r.status !== 'present') continue
    const parsed = parseSequenceName(r.name, r.ext)
    if (!parsed) continue
    const dir = dirOf(r.relPath)
    const key = `seq:${r.sourceId}:${dir.toLowerCase()}/${parsed.base.toLowerCase()}|${parsed.sep}|${parsed.ext}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { key, label: parsed.base, members: [] }
      buckets.set(key, bucket)
    }
    if (bucket.members.length < MAX_SET_FRAMES) {
      bucket.members.push({ row: r, index: parsed.index })
      rowToBucket.set(r.id, key)
    }
  }

  // Only keep buckets with >= 2 frames; sort each bucket numerically by frame index.
  const validSeqs = new Map<string, { summary: SpriteSetSummary; members: T[]; totalSize: number; maxMtime: number }>()
  for (const [key, b] of buckets) {
    if (b.members.length < 2) continue
    b.members.sort((a, c) => a.index - c.index || a.row.id - c.row.id)
    const members = b.members.map((m) => m.row)
    let totalSize = 0
    let maxMtime = 0
    for (const m of members) {
      totalSize += m.size
      if (m.mtimeMs > maxMtime) maxMtime = m.mtimeMs
    }
    validSeqs.set(key, {
      summary: {
        key,
        kind: 'sequence',
        label: b.label,
        frameCount: members.length,
        memberIds: members.map((m) => m.id),
      },
      members,
      totalSize,
      maxMtime,
    })
  }

  // 2. Emit output rows in original display order, placing each sequence at its first seen member's position.
  const out: (T & { spriteSet?: SpriteSetSummary; spriteSetChildOf?: string })[] = []
  const emittedSeq = new Set<string>()
  const setsByKey = new Map<string, SpriteSetSummary>()
  let collapsedCount = 0

  for (const r of rows) {
    const seqKey = rowToBucket.get(r.id)
    const seq = seqKey ? validSeqs.get(seqKey) : undefined
    if (seq) {
      if (emittedSeq.has(seq.summary.key)) continue
      emittedSeq.add(seq.summary.key)
      setsByKey.set(seq.summary.key, seq.summary)
      const first = seq.members[0]!
      const rep: T & { spriteSet?: SpriteSetSummary; spriteSetChildOf?: string } = {
        ...first,
        size: seq.totalSize,
        mtimeMs: seq.maxMtime,
        spriteSet: seq.summary,
      }
      out.push(rep)
      if (expanded.has(seq.summary.key)) {
        for (const m of seq.members) {
          out.push({ ...m, spriteSetChildOf: seq.summary.key })
        }
      } else {
        collapsedCount += seq.members.length - 1
      }
      continue
    }

    // Check single-file named strip or grid sheet.
    if (r.status === 'present') {
      const sheet = parseNamedStripOrSheet(r.name, r.ext)
      if (sheet) {
        const summary: SpriteSetSummary = {
          key: `sheet:${r.id}`,
          kind: sheet.kind,
          label: sheet.label,
          frameCount: sheet.frameCount,
          memberIds: [r.id],
          grid: { cols: sheet.cols, rows: sheet.rows },
        }
        setsByKey.set(summary.key, summary)
        out.push({ ...r, spriteSet: summary })
        continue
      }
    }

    out.push(r)
  }

  return { rows: out, collapsedCount, setsByKey }
}
