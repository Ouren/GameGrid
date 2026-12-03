'use server'

/**
 * Server side of the file browser (B4). Filtering, sorting and folder selection run in memory over
 * a cached, lightweight row list (about 100 bytes per file, so 50k files is a few MB), and only the
 * requested window of rows is sent to the browser. Code files are never listed. Files the engine writes
 * by itself (src/lib/engineFiles.ts) are left out unless the query asks for them; they stay indexed.
 */
import { getPayload } from 'payload'

import { createEngineClassifier } from '@/lib/engineFiles'
import { effectiveTagsMany, engineHiddenIds, filterFiles, filterGroupSchema, getPublishState, highlightFiles, loadFilterFacts, parseHighlightRules, reviewStatusForFiles, targetKeyOf } from '@/model'
import type { Highlight } from '@/model'
import config from '@/payload.config'
import { GROUP_BYS } from '@/prefs/filterState'
import type { GroupBy } from '@/prefs/filterState'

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
  /** A stacked filter group (File IO's `filterGroupSchema`); invalid input is ignored. Evaluated by `matchesFilter`. */
  filters?: unknown
  /** Group the list by a field. Groups are ordered by label (unset last); sort applies inside each group. */
  groupBy?: GroupBy
  /** Keys of collapsed groups: their files are left out of `rows` and `total`, but the group stays in `groups`. */
  collapsed?: string[]
  /** The profile's highlight rules; invalid or over-limit rules are ignored here (the editor and File IO refuse them on save). */
  highlights?: unknown
  /** Show GameMaker resources in the folders of GameMaker's own IDE (from the project) instead of the folders on disk. Default on. */
  gmIde?: boolean
  /** Include the files the engine writes by itself (.import, .uid, Unity .meta ...). Off by default: they are hidden, not removed. */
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
  rows: (BrowserRow & { tags: BrowserTag[]; review?: { status: string; versionId: number | string }; highlight?: Highlight; publish?: 'published' | 'changed' })[]
  facets: { types: string[]; statuses: string[] }
}

export interface TreeDir {
  sourceId: string
  path: string
  count: number
}

type P = Awaited<ReturnType<typeof getPayload>>

const TTL_MS = 2000
/** The row list, plus the ids of engine files among them (see src/lib/engineFiles.ts); those stay in `rows`. */
interface Loaded {
  rows: BrowserRow[]
  hidden: Set<number>
  /** GameMaker resource file id -> the path it has in the IDE's folder tree (project folder, IDE folder, name). */
  ide: Map<number, string>
}
let cache: ({ at: number } & Loaded) | null = null
let inflight: Promise<Loaded> | null = null

async function loadRows(payload: P, force: boolean): Promise<Loaded> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache
  if (inflight) return inflight
  inflight = (async () => {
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
    // Markers (project.godot ...) are in the rows themselves, so no extra query finds them.
    const classifier = createEngineClassifier(rows.filter((r) => r.status !== 'missing'))
    const hidden = new Set([...(await engineHiddenIds(payload, rows, { classifier }))].map(Number))
    cache = { at: Date.now(), rows, hidden, ide: await loadIdePaths(payload, rows) }
    return cache
  })().finally(() => {
    inflight = null
  })
  return inflight
}

/**
 * Where GameMaker resources sit in the IDE's own folder tree. The folder is read from each resource's
 * stored analysis (`folder`), so nothing is opened here. A resource whose analysis is missing or has no
 * folder keeps its disk path. Skipped when no GameMaker project is in the index.
 */
async function loadIdePaths(payload: P, rows: BrowserRow[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  if (!rows.some((r) => r.ext === 'yyp')) return out
  const byId = new Map(rows.map((r) => [String(r.id), r]))
  const res = await payload.find({ collection: 'file-metadata', where: { analyzer: { equals: 'gamemaker' } }, select: { fileRecordId: true, data: true }, limit: 0, pagination: false, depth: 0 })
  for (const m of res.docs) {
    const r = byId.get(String(m.fileRecordId))
    const folder = (m.data as { folder?: unknown } | null)?.folder
    if (!r || typeof folder !== 'string' || !folder) continue
    const parts = r.relPath.split('/')
    // <project>/<type>/<name>/<name>.yy: the project folder is everything above the last three parts.
    if (parts.length < 3 || parts[parts.length - 2] + '.yy' !== parts[parts.length - 1]) continue
    out.set(r.id, [...parts.slice(0, -3), folder, r.name].join('/'))
  }
  return out
}

const fileIdOf = (t: { relationTo: string; value: unknown }): number | null =>
  t.relationTo === 'files' ? Number(typeof t.value === 'object' && t.value ? (t.value as { id: number }).id : t.value) : null

/** File ids that carry the tag once the user's overrides are applied (derived + add - remove). */
async function idsWithTag(payload: P, rawName: string): Promise<Set<number>> {
  const name = rawName.trim().toLowerCase()
  const ids = new Set<number>()
  const tag = (await payload.find({ collection: 'tags', where: { name: { equals: name } }, limit: 1, depth: 0 })).docs[0]
  if (!tag) return ids
  const [assigned, overrides] = await Promise.all([
    payload.find({ collection: 'tag-assignments', where: { tag: { equals: tag.id } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tag-overrides', where: { tag: { equals: tag.id } }, limit: 0, pagination: false, depth: 0 }),
  ])
  for (const a of assigned.docs) {
    const id = fileIdOf(a.target)
    if (id !== null) ids.add(id)
  }
  for (const o of overrides.docs) {
    const id = fileIdOf(o.target)
    if (id === null) continue
    if (o.action === 'add') ids.add(id)
    else ids.delete(id)
  }
  return ids
}

const dirOf = (relPath: string) => {
  const i = relPath.lastIndexOf('/')
  return i < 0 ? '' : relPath.slice(0, i)
}

type Labeler = (r: BrowserRow) => { label: string; unset: boolean }

const REVIEW_WORDS: Record<string, string> = { pending: 'Pending', 'needs-changes': 'Needs changes', approved: 'Approved' }

/** Label (and "is it the unset bucket") of a row for a grouping. Review and published use File IO's batched fact loader. */
async function groupLabeler(payload: P, by: Exclude<GroupBy, 'none'>, rows: BrowserRow[], folderDir: string, pathOf: (r: BrowserRow) => string = (r) => r.relPath): Promise<Labeler> {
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

export async function browserQuery(query: BrowserQuery): Promise<BrowserPage> {
  const payload = await getPayload({ config: await config })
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

  // Stacked filters: File IO's evaluator, with facts loaded in batches only for the fields in use.
  const group = filterGroupSchema.safeParse(query.filters)
  if (group.success && group.data.clauses.length > 0) rows = await filterFiles(payload, rows, group.data)

  // Engine files stay indexed and tracked; this view leaves them out and says how many it left out.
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
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' })
    return (c || a.id - b.id) * dir
  })

  // Grouping: order the rows by group (label order, unset last), keeping the sort order inside each group.
  let groups: BrowserGroup[] | undefined
  const by = GROUP_BYS.includes(query.groupBy as GroupBy) ? (query.groupBy as GroupBy) : 'none'
  if (by !== 'none') {
    const labelOf = await groupLabeler(payload, by, rows, folderDir, pathOf)
    const order = new Map<string, { label: string; unset: boolean; n: number }>()
    const labels = new Map<number, { label: string; unset: boolean }>()
    for (const r of rows) {
      const l = labelOf(r)
      labels.set(r.id, l)
      const e = order.get(l.label)
      if (e) e.n++
      else order.set(l.label, { label: l.label, unset: l.unset, n: 1 })
    }
    const sorted = [...order.values()].sort((a, b) => Number(a.unset) - Number(b.unset) || a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }))
    const rank = new Map(sorted.map((g, i) => [g.label, i]))
    rows = [...rows].sort((a, b) => rank.get(labels.get(a.id)!.label)! - rank.get(labels.get(b.id)!.label)!)
    const collapsed = new Set(query.collapsed ?? [])
    groups = sorted.map((g) => ({ key: g.label, label: g.label, count: g.n, collapsed: collapsed.has(g.label) }))
    rows = rows.filter((r) => !collapsed.has(labels.get(r.id)!.label))
  }

  const offset = Math.max(0, Math.floor(query.offset ?? 0))
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 60)))
  const slice = rows.slice(offset, offset + limit)
  let rules: ReturnType<typeof parseHighlightRules> = []
  try {
    rules = parseHighlightRules(query.highlights ?? [])
  } catch {
    rules = []
  }
  const [tagMap, reviews, publishes, marks] = await Promise.all([
    effectiveTagsMany(payload, slice.map((r) => ({ relationTo: 'files' as const, value: r.id }))),
    reviewStatusForFiles(payload, slice.map((r) => r.id)),
    getPublishState(payload, slice.map((r) => r.id)),
    highlightFiles(payload, slice, rules),
  ])

  return {
    groups,
    total: rows.length,
    engineHidden,
    offset,
    rows: slice.map((r) => ({
      ...r,
      review: reviews.get(String(r.id)),
      highlight: marks.get(String(r.id)),
      publish: publishes.get(String(r.id))?.published ? (publishes.get(String(r.id))?.changedSincePublish ? ('changed' as const) : ('published' as const)) : undefined,
      tags: (tagMap.get(targetKeyOf({ relationTo: 'files', value: r.id })) ?? []).map((t) => ({ name: t.name, source: t.source, overridden: t.overridden })),
    })),
    facets: {
      types: [...new Set(visible.map((r) => r.assetType))].sort(),
      statuses: [...new Set(visible.map((r) => r.status))].sort(),
    },
  }
}

/** Folders per source with the number of files at or below each. */
export async function browserTree(opts: { showEngine?: boolean; gmIde?: boolean } = {}): Promise<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[]; gameMaker: boolean }> {
  const payload = await getPayload({ config: await config })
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

/** Drops the cached row list so the next query sees the latest index (used by live updates). */
export async function browserInvalidate(): Promise<void> {
  cache = null
}
