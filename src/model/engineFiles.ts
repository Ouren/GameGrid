/**
 * Which files are "engine files" right now: the pure rules (src/lib/engineFiles.ts) applied to the
 * index, minus anything the user attached something to. Used by the Files list and its counts, the
 * Overview, Recent changes and audits. Hidden, not dropped: nothing here deletes or changes a record.
 *
 * A file stays visible when a task, asset or version holds it, or a manual tag was added to it, so
 * work somebody did on a `.meta` or `.import` file is never lost from view.
 */
import type { Payload } from 'payload'

import { createEngineClassifier, MARKER_NAMES } from '../lib/engineFiles'
import type { EngineClassifier } from '../lib/engineFiles'

export { ENGINE_FILE_RULES } from '../lib/engineFiles'

type FileKey = { id: number | string; sourceId: string; relPath: string }

const idOf = (v: unknown): string | null => {
  const raw = v && typeof v === 'object' ? (v as { id?: unknown }).id : v
  return typeof raw === 'number' || typeof raw === 'string' ? String(raw) : null
}

/** Engine marker files that are on disk (or just off line), from the index. Small: a few rows per project. */
export async function findEngineMarkers(payload: Payload): Promise<{ sourceId: string; relPath: string }[]> {
  const client = (payload.db as unknown as { client?: { execute?: (q: string) => Promise<{ rows: Record<string, unknown>[] }> } })?.client
  if (client && typeof client.execute === 'function') {
    try {
      const qr = await client.execute(
        "SELECT source_id, rel_path FROM files WHERE status != 'missing' AND (LOWER(name) = 'project.godot' OR LOWER(name) = 'projectversion.txt' OR LOWER(name) LIKE '%.yyp' OR LOWER(name) LIKE '%.uproject' OR LOWER(name) LIKE '%.uplugin')",
      )
      return qr.rows.map((d) => ({ sourceId: String(d.source_id), relPath: String(d.rel_path) }))
    } catch {
      // Fall back to Payload ORM if schema/client shape differs.
    }
  }
  const res = await payload.find({
    collection: 'files',
    where: { and: [{ status: { not_equals: 'missing' } }, { or: MARKER_NAMES.map((n) => ({ name: { like: n } })) }] },
    select: { sourceId: true, relPath: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return res.docs.map((d) => ({ sourceId: String(d.sourceId), relPath: String(d.relPath) }))
}

export async function loadEngineClassifier(payload: Payload): Promise<EngineClassifier> {
  return createEngineClassifier(await findEngineMarkers(payload))
}

/** Ids of files that carry user work: held by a task, asset or version, or given a manual tag. */
export async function loadProtectedFileIds(payload: Payload): Promise<Set<string>> {
  const client = (payload.db as unknown as { client?: { execute?: (q: string) => Promise<{ rows: Record<string, unknown>[] }> } })?.client
  if (client && typeof client.execute === 'function') {
    try {
      const qr = await client.execute(
        "SELECT files_id AS fid FROM tasks_rels WHERE path = 'files' AND files_id IS NOT NULL " +
          "UNION SELECT files_id AS fid FROM assets_rels WHERE path = 'files' AND files_id IS NOT NULL " +
          "UNION SELECT files_id AS fid FROM versions_rels WHERE path = 'files' AND files_id IS NOT NULL " +
          'UNION SELECT thumbnail_id AS fid FROM versions WHERE thumbnail_id IS NOT NULL ' +
          "UNION SELECT r.files_id AS fid FROM tag_overrides_rels r INNER JOIN tag_overrides o ON o.id = r.parent_id WHERE o.action = 'add' AND r.path = 'target' AND r.files_id IS NOT NULL",
      )
      const out = new Set<string>()
      for (const row of qr.rows) {
        if (row.fid !== null && row.fid !== undefined) out.add(String(row.fid))
      }
      return out
    } catch {
      // Fall back to Payload ORM if schema/client shape differs.
    }
  }
  const out = new Set<string>()
  const read = (v: unknown) => {
    const list = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]
    for (const x of list) {
      const id = idOf(x)
      if (id !== null) out.add(id)
    }
  }
  const [tasks, assets, versions, overrides] = await Promise.all([
    payload.find({ collection: 'tasks', select: { files: true }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'assets', select: { files: true }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'versions', select: { files: true, thumbnail: true }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tag-overrides', where: { action: { equals: 'add' } }, select: { target: true }, limit: 0, pagination: false, depth: 0 }),
  ])
  for (const d of tasks.docs) read((d as { files?: unknown }).files)
  for (const d of assets.docs) read((d as { files?: unknown }).files)
  for (const d of versions.docs) {
    read((d as { files?: unknown }).files)
    read((d as { thumbnail?: unknown }).thumbnail)
  }
  for (const d of overrides.docs) {
    const t = (d as { target?: { relationTo?: string; value?: unknown } }).target
    if (t?.relationTo === 'files') read(t.value)
  }
  return out
}

export interface EngineHiddenOptions {
  /** Reuse a classifier (and its marker query) across several calls. */
  classifier?: EngineClassifier
  /** Reuse preloaded protected file ids across several sources or pagination rounds. */
  protectedIds?: ReadonlySet<string>
}

/** Ids (as strings) of the given files that are engine files and are not protected by user work. */
export async function engineHiddenIds(payload: Payload, files: readonly FileKey[], opts: EngineHiddenOptions = {}): Promise<Set<string>> {
  const classifier = opts.classifier ?? (await loadEngineClassifier(payload))
  const hidden = new Set<string>()
  if (!classifier.any) return hidden
  for (const f of files) if (classifier.reasonFor(f.sourceId, f.relPath)) hidden.add(String(f.id))
  if (hidden.size === 0) return hidden
  const protectedIds = opts.protectedIds ?? (await loadProtectedFileIds(payload))
  for (const id of protectedIds) hidden.delete(id)
  return hidden
}

/** Hidden engine files per class in one source: the Overview subtracts these from its counts. */
export async function engineHiddenCounts(payload: Payload, sourceId: string, opts: EngineHiddenOptions = {}): Promise<Record<string, number>> {
  const classifier = opts.classifier ?? (await loadEngineClassifier(payload))
  const counts: Record<string, number> = {}
  if (!classifier.any) return counts
  const client = (payload.db as unknown as { client?: { execute?: (q: string | { sql: string; args: unknown[] }) => Promise<{ rows: Record<string, unknown>[] }> } })?.client
  let rows: { id: number | string; sourceId: string; relPath: string; class: string }[]
  if (client && typeof client.execute === 'function') {
    try {
      const qr = await client.execute({
        sql: "SELECT id, source_id, rel_path, class FROM files WHERE source_id = ? AND status = 'present'",
        args: [sourceId],
      })
      rows = qr.rows.map((d) => ({
        id: d.id as number | string,
        sourceId: String(d.source_id),
        relPath: String(d.rel_path),
        class: String(d.class ?? ''),
      }))
    } catch {
      const res = await payload.find({
        collection: 'files',
        where: { and: [{ sourceId: { equals: sourceId } }, { status: { equals: 'present' } }] },
        select: { sourceId: true, relPath: true, class: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })
      rows = res.docs.map((d) => ({ id: d.id, sourceId: String(d.sourceId), relPath: String(d.relPath), class: String(d.class ?? '') }))
    }
  } else {
    const res = await payload.find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: sourceId } }, { status: { equals: 'present' } }] },
      select: { sourceId: true, relPath: true, class: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    rows = res.docs.map((d) => ({ id: d.id, sourceId: String(d.sourceId), relPath: String(d.relPath), class: String(d.class ?? '') }))
  }
  const hidden = await engineHiddenIds(payload, rows, { classifier, protectedIds: opts.protectedIds })
  for (const r of rows) if (hidden.has(String(r.id))) counts[r.class] = (counts[r.class] ?? 0) + 1
  return counts
}
