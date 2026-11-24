'use server'

/**
 * Server side of the file browser (B4). Filtering, sorting and folder selection run in memory over
 * a cached, lightweight row list (about 100 bytes per file, so 50k files is a few MB), and only the
 * requested window of rows is sent to the browser. Code files are never listed.
 */
import { getPayload } from 'payload'

import { effectiveTagsMany, filterFiles, filterGroupSchema, getPublishState, reviewStatusForFiles, targetKeyOf } from '@/model'
import config from '@/payload.config'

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
  sortKey?: 'name' | 'relPath' | 'size' | 'assetType' | 'mtimeMs'
  sortDir?: 'asc' | 'desc'
  offset?: number
  limit?: number
}

export interface BrowserPage {
  total: number
  offset: number
  rows: (BrowserRow & { tags: BrowserTag[]; review?: { status: string; versionId: number | string }; publish?: 'published' | 'changed' })[]
  facets: { types: string[]; statuses: string[] }
}

export interface TreeDir {
  sourceId: string
  path: string
  count: number
}

type P = Awaited<ReturnType<typeof getPayload>>

const TTL_MS = 2000
let cache: { at: number; rows: BrowserRow[] } | null = null
let inflight: Promise<BrowserRow[]> | null = null

async function loadRows(payload: P, force: boolean): Promise<BrowserRow[]> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.rows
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
    cache = { at: Date.now(), rows }
    return rows
  })().finally(() => {
    inflight = null
  })
  return inflight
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

export async function browserQuery(query: BrowserQuery): Promise<BrowserPage> {
  const payload = await getPayload({ config: await config })
  const all = await loadRows(payload, false)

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
      if (folderDir && !r.relPath.startsWith(folderDir + '/')) return false
    }
    return true
  })

  // Stacked filters: File IO's evaluator, with facts loaded in batches only for the fields in use.
  const group = filterGroupSchema.safeParse(query.filters)
  if (group.success && group.data.clauses.length > 0) rows = await filterFiles(payload, rows, group.data)

  const key = query.sortKey ?? 'name'
  const dir = query.sortDir === 'desc' ? -1 : 1
  rows = [...rows].sort((a, b) => {
    const x = a[key]
    const y = b[key]
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' })
    return (c || a.id - b.id) * dir
  })

  const offset = Math.max(0, Math.floor(query.offset ?? 0))
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 60)))
  const slice = rows.slice(offset, offset + limit)
  const [tagMap, reviews, publishes] = await Promise.all([
    effectiveTagsMany(payload, slice.map((r) => ({ relationTo: 'files' as const, value: r.id }))),
    reviewStatusForFiles(payload, slice.map((r) => r.id)),
    getPublishState(payload, slice.map((r) => r.id)),
  ])

  return {
    total: rows.length,
    offset,
    rows: slice.map((r) => ({
      ...r,
      review: reviews.get(String(r.id)),
      publish: publishes.get(String(r.id))?.published ? (publishes.get(String(r.id))?.changedSincePublish ? ('changed' as const) : ('published' as const)) : undefined,
      tags: (tagMap.get(targetKeyOf({ relationTo: 'files', value: r.id })) ?? []).map((t) => ({ name: t.name, source: t.source, overridden: t.overridden })),
    })),
    facets: {
      types: [...new Set(all.map((r) => r.assetType))].sort(),
      statuses: [...new Set(all.map((r) => r.status))].sort(),
    },
  }
}

/** Folders per source with the number of files at or below each. */
export async function browserTree(): Promise<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[] }> {
  const payload = await getPayload({ config: await config })
  const all = await loadRows(payload, false)
  const counts = new Map<string, number>()
  const perSource = new Map<string, number>()
  for (const r of all) {
    perSource.set(r.sourceId, (perSource.get(r.sourceId) ?? 0) + 1)
    let d = dirOf(r.relPath)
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
  return { sources, dirs }
}

/** Drops the cached row list so the next query sees the latest index (used by live updates). */
export async function browserInvalidate(): Promise<void> {
  cache = null
}
