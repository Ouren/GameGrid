/**
 * Cached server-side file-browser index and search module (B4).
 * Filtering, sorting, and folder selection run in memory over a lightweight cached row list
 * (~100 bytes per file). Code files are never listed; engine-written files stay indexed and are
 * omitted unless requested. Plain server module (no `'use server'`), so model modules, route
 * handlers, and tests call it directly without exposing server-only helpers as Server Actions.
 */
import type { Payload } from 'payload'

import { createEngineClassifier } from '@/lib/engineFiles'
import type { FileKind } from '@/lib/fileKind'
import { gmIdeTreePaths } from '@/lib/gamemakerView'
import { groupSpriteSets, type SpriteSetSummary } from '@/lib/spriteSets'
import {
  effectiveTagsMany,
  engineHiddenIds,
  filterFiles,
  filterGroupSchema,
  getPublishState,
  highlightFiles,
  loadFilterFacts,
  parseHighlightRules,
  reviewStatusForFiles,
  targetKeyOf,
} from '@/model'
import type { Highlight } from '@/model'
import { deriveEngineSubtype, ENGINE_SUBTYPE_ANALYZERS, isEngineSubtypeCandidate } from '@/model/fileSpecs'
import { PALETTE_FILE_HITS_MAX, PALETTE_QUERY_MAX } from '@/model/palette'
import { effectiveTagNamesFor } from '@/model/tags'
import { getLocksForFiles, type VcsLockEntry } from '@/model/vcsLocks'
import { GROUP_BYS, type GroupBy } from '@/prefs/filterState'

export interface BrowserRow {
  id: number
  sourceId: string
  name: string
  relPath: string
  ext: string
  assetType: string
  class: string
  status: string
  size: number
  mtimeMs: number
}

export interface BrowserTag {
  name: string
  source: 'derived' | 'manual'
  overridden: boolean
}

export interface BrowserQuery {
  q?: string
  tag?: string
  assetType?: string
  status?: string
  /** `${sourceId}:${dir}`; empty dir is the source root (everything under it). */
  folder?: string
  /** A stacked filter group (File IO's `filterGroupSchema`); invalid input is ignored. */
  filters?: unknown
  /** Group the list by a field. Groups are ordered by label (unset last); sort applies inside each group. */
  groupBy?: GroupBy
  /** Keys of collapsed groups: their files are left out of `rows` and `total`, but the group stays in `groups`. */
  collapsed?: string[]
  /** The profile's highlight rules; invalid or over-limit rules are ignored here. */
  highlights?: unknown
  /** Show GameMaker resources in GameMaker's IDE folder tree instead of disk folders. Default on. */
  gmIde?: boolean
  /** Group loose numbered image sequences and named strips/sheets into expandable sprite sets. Default on. */
  groupSpriteSets?: boolean
  /** Keys of currently expanded multi-file sprite sets. */
  expandedSets?: string[]
  /** Include engine-written files (.import, .uid, Unity .meta ...). Off by default. */
  showEngine?: boolean
  sortKey?: 'name' | 'relPath' | 'size' | 'assetType' | 'mtimeMs'
  sortDir?: 'asc' | 'desc'
  offset?: number
  limit?: number
}

export interface BrowserGroup {
  key: string
  label: string
  /** All files in the group (also when it is collapsed). */
  count: number
  collapsed: boolean
}

export interface BrowserPage {
  /** One entry per group when `groupBy` is set. */
  groups?: BrowserGroup[]
  total: number
  /** Engine files that match this query but are left out (0 when they are shown). */
  engineHidden: number
  offset: number
  rows: (BrowserRow & {
    tags: BrowserTag[]
    review?: { status: string; versionId: number | string }
    highlight?: Highlight
    publish?: 'published' | 'changed'
    /** Active binary lock or checkout from Git LFS, Perforce, or Unity VCS. */
    vcsLock?: VcsLockEntry
    /** Engine-derived display subtype (e.g. "StandardMaterial3D", "spatial shader", "Unity prefab"). */
    typeLabel?: string
    /** Engine-derived icon hint (e.g. "material" for a .tres holding a Godot material). */
    kindHint?: FileKind
    /** View-level sprite set summary for grouped loose image sequences and named strips/sheets. */
    spriteSet?: SpriteSetSummary
    /** Key of the expanded sprite set this child frame row belongs to. */
    spriteSetChildOf?: string
  })[]
  facets: { types: string[]; statuses: string[] }
}

export interface TreeDir {
  sourceId: string
  path: string
  count: number
}

/** A file the Ctrl+K palette can jump to. */
export type CachedFileHit = Pick<BrowserRow, 'id' | 'sourceId' | 'name' | 'relPath' | 'assetType'>

export interface CachedFileFilter {
  /** Folder sources of the active project; rows from any other source are skipped. */
  sourceIds: ReadonlySet<string> | readonly string[]
  /** Engine-written file ids (see src/lib/engineFiles.ts); skipped. */
  hidden?: ReadonlySet<number>
  query: string
  /** Clamped to 1..PALETTE_FILE_HITS_MAX. */
  limit?: number
}

const TTL_MS = 2000
/** Pre-built natural collator: avoids rebuilding ICU options on every comparator call during 50k-row sorts. */
const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

interface Loaded {
  rows: BrowserRow[]
  hidden: Set<number>
  /** GameMaker resource file id -> the path it has in the IDE's folder tree. */
  ide: Map<number, string>
}

interface BrowserCacheSlot {
  cache: ({ at: number } & Loaded) | null
  inflight: Promise<Loaded> | null
}

// Shared across Next.js route/action bundles so invalidateBrowserCache() always reaches queryBrowserFiles().
const G = globalThis as unknown as { __ggBrowserCache?: BrowserCacheSlot }
const slot = (): BrowserCacheSlot => (G.__ggBrowserCache ??= { cache: null, inflight: null })

async function loadRows(payload: Payload, force: boolean): Promise<Loaded> {
  const s = slot()
  if (!force && s.cache && Date.now() - s.cache.at < TTL_MS) return s.cache
  if (s.inflight) return s.inflight
  s.inflight = (async () => {
    const res = await payload.find({
      collection: 'files',
      where: { class: { not_equals: 'code' } },
      limit: 0,
      pagination: false,
      depth: 0,
      select: { sourceId: true, name: true, relPath: true, ext: true, assetType: true, class: true, status: true, size: true, mtimeMs: true },
    })
    const rows: BrowserRow[] = res.docs.map((d) => ({
      id: Number(d.id),
      sourceId: String(d.sourceId),
      name: String(d.name),
      relPath: String(d.relPath),
      ext: String(d.ext ?? ''),
      assetType: String(d.assetType ?? ''),
      class: String(d.class ?? ''),
      status: String(d.status ?? ''),
      size: Number(d.size ?? 0),
      mtimeMs: Number(d.mtimeMs ?? 0),
    }))
    const classifier = createEngineClassifier(rows.filter((r) => r.status !== 'missing'))
    const hidden = new Set([...(await engineHiddenIds(payload, rows, { classifier }))].map(Number))
    s.cache = { at: Date.now(), rows, hidden, ide: await loadIdePaths(payload, rows) }
    return s.cache
  })().finally(() => {
    s.inflight = null
  })
  return s.inflight
}

/** Where GameMaker files sit in the IDE's own folder tree: see `gmIdeTreePaths`. */
async function loadIdePaths(payload: Payload, rows: BrowserRow[]): Promise<Map<number, string>> {
  if (!rows.some((r) => r.ext === 'yyp')) return new Map()
  const known = new Set(rows.map((r) => String(r.id)))
  const res = await payload.find({
    collection: 'file-metadata',
    where: { analyzer: { equals: 'gamemaker' } },
    select: { fileRecordId: true, data: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const folders = new Map<number, string>()
  for (const m of res.docs) {
    const folder = (m.data as { folder?: unknown } | null)?.folder
    if (known.has(String(m.fileRecordId)) && typeof folder === 'string') folders.set(Number(m.fileRecordId), folder)
  }
  return gmIdeTreePaths(rows, folders)
}

/** File ids that carry the tag once user overrides are applied (delegates to `effectiveTagNamesFor`). */
async function idsWithTag(payload: Payload, rawName: string): Promise<Set<number>> {
  const name = rawName.trim().toLowerCase()
  const ids = new Set<number>()
  if (!name) return ids
  const byTarget = await effectiveTagNamesFor(payload, [{ value: name, exact: true }])
  for (const key of byTarget.keys()) {
    if (!key.startsWith('files:')) continue
    const id = Number(key.slice('files:'.length))
    if (Number.isFinite(id)) ids.add(id)
  }
  return ids
}

const dirOf = (relPath: string) => {
  const i = relPath.lastIndexOf('/')
  return i < 0 ? '' : relPath.slice(0, i)
}

type Labeler = (r: BrowserRow) => { label: string; unset: boolean }

const REVIEW_WORDS: Record<string, string> = { pending: 'Pending', 'needs-changes': 'Needs changes', approved: 'Approved' }

/** Label (and "is it the unset bucket") of a row for a grouping. */
async function groupLabeler(
  payload: Payload,
  by: Exclude<GroupBy, 'none'>,
  rows: BrowserRow[],
  folderDir: string,
  pathOf: (r: BrowserRow) => string = (r) => r.relPath,
): Promise<Labeler> {
  const set = (label: string) => ({ label, unset: false })
  const unset = (label: string) => ({ label, unset: true })
  switch (by) {
    case 'type':
      return (r) => (r.assetType ? set(r.assetType) : unset('(no type)'))
    case 'class':
      return (r) => (r.class ? set(r.class) : unset('(no class)'))
    case 'status':
      return (r) => (r.status ? set(r.status) : unset('(no status)'))
    case 'source': {
      const docs = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0, select: { name: true } })
      const names = new Map(docs.docs.map((d) => [String(d.id), String(d.name)]))
      return (r) => set(names.get(r.sourceId) ?? `Source ${r.sourceId}`)
    }
    case 'folder': {
      const base = folderDir ? folderDir + '/' : ''
      return (r) => {
        const path = pathOf(r)
        const rel = base && path.startsWith(base) ? path.slice(base.length) : path
        const i = rel.indexOf('/')
        return i < 0 ? unset('(files here)') : set(rel.slice(0, i))
      }
    }
    case 'review': {
      const facts = await loadFilterFacts(payload, rows, { mode: 'all', clauses: [{ field: 'review', op: 'is', value: 'none' }] })
      return (r) => {
        const v = facts.get(String(r.id))?.review
        return v && v !== 'none' ? set(REVIEW_WORDS[v] ?? v) : unset('Not in a version')
      }
    }
    case 'published': {
      const facts = await loadFilterFacts(payload, rows, { mode: 'all', clauses: [{ field: 'published', op: 'is', value: 'yes' }] })
      return (r) => {
        const v = facts.get(String(r.id))?.published
        return v === 'changed' ? set('Changed since publish') : v === 'yes' ? set('Published') : unset('Not published')
      }
    }
  }
}

/** Loads lightweight engine display subtypes for one visible slice using the canonical list in `fileSpecs.ts`. */
async function loadEngineSubtypes(
  payload: Payload,
  slice: BrowserRow[],
): Promise<Map<number, { typeLabel?: string; kindHint?: FileKind }>> {
  const ids = slice.filter((r) => isEngineSubtypeCandidate(r.ext, r.name)).map((r) => String(r.id))
  const out = new Map<number, { typeLabel?: string; kindHint?: FileKind }>()
  if (!ids.length) return out
  const res = await payload.find({
    collection: 'file-metadata',
    where: {
      and: [
        { fileRecordId: { in: ids } },
        { analyzer: { in: [...ENGINE_SUBTYPE_ANALYZERS] } },
      ],
    },
    select: { fileRecordId: true, analyzer: true, data: true, error: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const byFile = new Map<number, Map<string, Record<string, unknown>>>()
  for (const m of res.docs) {
    if (m.error || !m.data || typeof m.data !== 'object') continue
    const id = Number(m.fileRecordId)
    let map = byFile.get(id)
    if (!map) {
      map = new Map()
      byFile.set(id, map)
    }
    map.set(m.analyzer, m.data as Record<string, unknown>)
  }
  for (const [id, map] of byFile) {
    const sub = deriveEngineSubtype(map)
    if (sub.subtypeLabel || sub.kindHint) {
      out.set(id, {
        ...(sub.subtypeLabel ? { typeLabel: sub.subtypeLabel } : {}),
        ...(sub.kindHint ? { kindHint: sub.kindHint } : {}),
      })
    }
  }
  return out
}

/** Queries, filters, sorts, groups, and enriches one page of indexed files from the cached row list. */
export async function queryBrowserFiles(payload: Payload, query: BrowserQuery = {}): Promise<BrowserPage> {
  const { rows: all, hidden, ide } = await loadRows(payload, false)
  const pathOf = (r: BrowserRow) => (query.gmIde === false ? r.relPath : ide.get(r.id) ?? r.relPath)
  const showEngine = query.showEngine === true
  const visible = showEngine || hidden.size === 0 ? all : all.filter((r) => !hidden.has(r.id))

  const q = (query.q ?? '').trim().toLowerCase()
  const tagIds = query.tag?.trim() ? await idsWithTag(payload, query.tag) : null
  let folderSource: string | null = null
  let folderDir = ''
  if (query.folder) {
    const i = query.folder.indexOf(':')
    folderSource = i < 0 ? query.folder : query.folder.slice(0, i)
    folderDir = i < 0 ? '' : query.folder.slice(i + 1)
  }

  let rows = all.filter((r) => {
    if (query.assetType && r.assetType !== query.assetType) return false
    if (query.status && r.status !== query.status) return false
    if (q && !r.name.toLowerCase().includes(q) && !r.relPath.toLowerCase().includes(q)) return false
    if (tagIds && !tagIds.has(r.id)) return false
    if (folderSource !== null) {
      if (r.sourceId !== folderSource) return false
      if (folderDir && !pathOf(r).startsWith(folderDir + '/')) return false
    }
    return true
  })

  const group = filterGroupSchema.safeParse(query.filters)
  if (group.success && group.data.clauses.length > 0) rows = await filterFiles(payload, rows, group.data)

  let engineHidden = 0
  if (!showEngine && hidden.size > 0) {
    const shown = rows.filter((r) => !hidden.has(r.id))
    engineHidden = rows.length - shown.length
    rows = shown
  }

  const key = query.sortKey ?? 'name'
  const dir = query.sortDir === 'desc' ? -1 : 1
  rows = [...rows].sort((a, b) => {
    const x = a[key]
    const y = b[key]
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : NATURAL_COLLATOR.compare(String(x), String(y))
    return (c || a.id - b.id) * dir
  })

  type ViewRow = BrowserRow & { spriteSet?: SpriteSetSummary; spriteSetChildOf?: string }
  let viewRows: ViewRow[] =
    query.groupSpriteSets === false
      ? rows
      : groupSpriteSets(rows, { expanded: new Set(query.expandedSets ?? []) }).rows

  let groups: BrowserGroup[] | undefined
  const by = GROUP_BYS.includes(query.groupBy as GroupBy) ? (query.groupBy as GroupBy) : 'none'
  if (by !== 'none') {
    const labelOf = await groupLabeler(payload, by, viewRows, folderDir, pathOf)
    const order = new Map<string, { label: string; unset: boolean; n: number }>()
    const labels = new Map<ViewRow, { label: string; unset: boolean }>()
    for (const r of viewRows) {
      const l = labelOf(r)
      labels.set(r, l)
      const e = order.get(l.label)
      if (e) e.n++
      else order.set(l.label, { label: l.label, unset: l.unset, n: 1 })
    }
    const sorted = [...order.values()].sort((a, b) => Number(a.unset) - Number(b.unset) || NATURAL_COLLATOR.compare(a.label, b.label))
    const rank = new Map(sorted.map((g, i) => [g.label, i]))
    viewRows = [...viewRows].sort((a, b) => rank.get(labels.get(a)!.label)! - rank.get(labels.get(b)!.label)!)
    const collapsed = new Set(query.collapsed ?? [])
    groups = sorted.map((g) => ({ key: g.label, label: g.label, count: g.n, collapsed: collapsed.has(g.label) }))
    viewRows = viewRows.filter((r) => !collapsed.has(labels.get(r)!.label))
  }

  const offset = Math.max(0, Math.floor(query.offset ?? 0))
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 60)))
  const slice = viewRows.slice(offset, offset + limit)
  let rules: ReturnType<typeof parseHighlightRules> = []
  try {
    rules = parseHighlightRules(query.highlights ?? [])
  } catch {
    rules = []
  }
  const [tagMap, reviews, publishes, marks, engineSubtypes, vcsLocks] = await Promise.all([
    effectiveTagsMany(payload, slice.map((r) => ({ relationTo: 'files' as const, value: r.id }))),
    reviewStatusForFiles(payload, slice.map((r) => r.id)),
    getPublishState(payload, slice.map((r) => r.id)),
    highlightFiles(payload, slice, rules),
    loadEngineSubtypes(payload, slice),
    getLocksForFiles(payload, slice).catch(() => new Map<number, VcsLockEntry>()),
  ])

  return {
    groups,
    total: viewRows.length,
    engineHidden,
    offset,
    rows: slice.map((r) => {
      const sub = engineSubtypes.get(r.id)
      const vcsLock = vcsLocks.get(r.id)
      return {
        ...r,
        review: reviews.get(String(r.id)),
        highlight: marks.get(String(r.id)),
        publish: publishes.get(String(r.id))?.published ? (publishes.get(String(r.id))?.changedSincePublish ? ('changed' as const) : ('published' as const)) : undefined,
        ...(vcsLock ? { vcsLock } : {}),
        tags: (tagMap.get(targetKeyOf({ relationTo: 'files', value: r.id })) ?? []).map((t) => ({ name: t.name, source: t.source, overridden: t.overridden })),
        ...(sub?.typeLabel ? { typeLabel: sub.typeLabel } : {}),
        ...(sub?.kindHint ? { kindHint: sub.kindHint } : {}),
      }
    }),
    facets: {
      types: [...new Set(visible.map((r) => r.assetType))].sort(),
      statuses: [...new Set(visible.map((r) => r.status))].sort(),
    },
  }
}

/** Folders per source with the number of files at or below each. */
export async function buildBrowserTree(
  payload: Payload,
  opts: { showEngine?: boolean; gmIde?: boolean } = {},
): Promise<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[]; gameMaker: boolean }> {
  const { rows: all, hidden, ide } = await loadRows(payload, false)
  const counts = new Map<string, number>()
  const perSource = new Map<string, number>()
  for (const r of all) {
    if (opts.showEngine !== true && hidden.has(r.id)) continue
    perSource.set(r.sourceId, (perSource.get(r.sourceId) ?? 0) + 1)
    let d = dirOf(opts.gmIde === false ? r.relPath : ide.get(r.id) ?? r.relPath)
    while (d) {
      const k = `${r.sourceId}:${d}`
      counts.set(k, (counts.get(k) ?? 0) + 1)
      d = dirOf(d)
    }
  }
  const srcDocs = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0 })
  const sources = srcDocs.docs.map((s) => ({ id: String(s.id), name: s.name, count: perSource.get(String(s.id)) ?? 0 }))
  const dirs: TreeDir[] = [...counts.entries()]
    .map(([k, count]) => {
      const i = k.indexOf(':')
      return { sourceId: k.slice(0, i), path: k.slice(i + 1), count }
    })
    .sort((a, b) => (a.sourceId + a.path < b.sourceId + b.path ? -1 : 1))
  return { sources, dirs, gameMaker: ide.size > 0 }
}

const clampFileLimit = (limit: number | undefined) =>
  Math.min(PALETTE_FILE_HITS_MAX, Math.max(1, Math.floor(Number.isFinite(limit) ? Number(limit) : PALETTE_FILE_HITS_MAX)))

/**
 * Synchronous palette file match over the cached row list: one pass, no sort of the whole list.
 * Rank 0 is an exact file name, 1 a name prefix, 2 a name substring, 3 a path substring; ties go
 * to the shorter, then alphabetically first name. Code files, engine-written files, and other
 * projects' sources never match.
 */
export function filterCachedFileRows(rows: readonly BrowserRow[], filter: CachedFileFilter): CachedFileHit[] {
  const q = String(filter.query ?? '').slice(0, PALETTE_QUERY_MAX).trim().toLowerCase()
  if (!q) return []
  const sources = filter.sourceIds instanceof Set ? (filter.sourceIds as ReadonlySet<string>) : new Set(filter.sourceIds as readonly string[])
  if (sources.size === 0) return []
  const hidden = filter.hidden
  const limit = clampFileLimit(filter.limit)
  const top: { row: BrowserRow; rank: number }[] = []
  const before = (a: { row: BrowserRow; rank: number }, b: { row: BrowserRow; rank: number }) =>
    a.rank !== b.rank ? a.rank < b.rank : a.row.name.length !== b.row.name.length ? a.row.name.length < b.row.name.length : a.row.relPath < b.row.relPath
  for (const row of rows) {
    if (!sources.has(row.sourceId) || row.class === 'code' || hidden?.has(row.id)) continue
    const name = row.name.toLowerCase()
    let rank: number
    if (name === q) rank = 0
    else if (name.startsWith(q)) rank = 1
    else if (name.includes(q)) rank = 2
    else if (row.relPath.toLowerCase().includes(q)) rank = 3
    else continue
    const entry = { row, rank }
    if (top.length === limit && !before(entry, top[top.length - 1])) continue
    let i = top.length
    while (i > 0 && before(entry, top[i - 1])) i--
    top.splice(i, 0, entry)
    if (top.length > limit) top.pop()
  }
  return top.map(({ row }) => ({ id: row.id, sourceId: row.sourceId, name: row.name, relPath: row.relPath, assetType: row.assetType }))
}

/** Files in the active project's folders whose name or path matches, from the cached row list. */
export async function searchCachedFiles(
  payload: Payload,
  opts: { projectId: number | string; query: string; limit?: number },
): Promise<CachedFileHit[]> {
  const pid = Number(opts.projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) return []
  const query = String(opts.query ?? '').slice(0, PALETTE_QUERY_MAX)
  if (!query.trim()) return []
  const sources = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: pid } },
    limit: 0,
    pagination: false,
    depth: 0,
    select: { name: true },
  })
  const sourceIds = new Set(sources.docs.map((d) => String(d.id)))
  if (sourceIds.size === 0) return []
  const { rows, hidden } = await loadRows(payload, false)
  return filterCachedFileRows(rows, { sourceIds, hidden, query, limit: opts.limit })
}

/** Drops the cached row list so the next query sees the latest index (used by live updates and deletes). */
export function invalidateBrowserCache(): void {
  slot().cache = null
}
