/**
 * Transactional lifecycle mutations for projects, assets, and versions (Deepening #1).
 * Pure domain module (no Next.js cache imports or server-action framing): enforces monotonic
 * version numbering, count-guarded two-phase deletes with FK-safe self-reference nulling,
 * and transactional "Really Delete?" project teardown while preserving Projects.ts `refuseWhileTracked`.
 */
import { sql } from 'drizzle-orm'
import type { Payload, PayloadRequest, Where } from 'payload'

import type { ProjectCounts } from '../components/app/projectView'
import { ASSET_TYPES, type AssetType } from './assetConstants'
import { CHUNK, inTransaction, txDb } from './tx'

export { ASSET_TYPES }
export type { AssetType }

export interface DeleteFacts {
  versions: number
  reviews: number
  publishes: number
  notes: number
  tags: number
  tasks: number
}

export type EntityDeleteResult = { ok: true; assetId: number | null } | { ok: false; error: string }
export type LifecycleResult<T = object> = ({ ok: true } & T) | { ok: false; error: string }
export type ReallyDeleteProjectResult =
  | { ok: true; id: number; nextProjectId: number; recreatedDefault: boolean }
  | { ok: false; error: string }

const CHANGED = 'This changed since you looked: check again.'
const DEFAULT_PROJECT_NAME = 'My project'

const numList = (ids: readonly number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `)
const strList = (xs: readonly string[]) => sql.join(xs.map((s) => sql`${s}`), sql`, `)

const filesOf = (v: { files?: unknown }): number[] =>
  ((v.files ?? []) as unknown[]).map((f) => Number(f && typeof f === 'object' ? (f as { id: number }).id : f))

const sameFacts = (a: DeleteFacts, b: DeleteFacts | undefined) =>
  !!b && (Object.keys(a) as (keyof DeleteFacts)[]).every((k) => a[k] === b[k])

const sameProjectCounts = (a: ProjectCounts, b: ProjectCounts | undefined) =>
  !!b && (Object.keys(a) as (keyof ProjectCounts)[]).every((k) => a[k] === b[k])

/** Creates an asset together with its initial v1 version in a single transaction. */
export async function createAssetWithV1(
  payload: Payload,
  input: { projectId: number; name: string; assetType: AssetType; fileIds: number[] },
): Promise<{ assetId: number; versionId: number }> {
  return inTransaction(payload, async (req) => {
    const asset = await payload.create({
      collection: 'assets',
      data: { project: input.projectId, name: input.name, assetType: input.assetType, status: 'todo', files: input.fileIds },
      depth: 0,
      req,
    })
    const version = await payload.create({
      collection: 'versions',
      data: { asset: asset.id, files: input.fileIds, reviewStatus: 'pending' },
      depth: 0,
      req,
    })
    return { assetId: Number(asset.id), versionId: Number(version.id) }
  })
}

/** Appends a monotonic next version onto an existing asset inside a transaction. */
export async function recordNextVersion(
  payload: Payload,
  input: { assetId: number; fileIds: number[]; description?: string },
): Promise<LifecycleResult<{ versionId: number; number: number }>> {
  return inTransaction(payload, async (req) => {
    const asset = await payload.findByID({ collection: 'assets', id: input.assetId, depth: 0, req }).catch(() => null)
    if (!asset) return { ok: false, error: 'Pick an asset.' }
    const version = await payload.create({
      collection: 'versions',
      data: {
        asset: asset.id,
        files: input.fileIds,
        reviewStatus: 'pending',
        description: input.description?.trim().slice(0, 200) || undefined,
      },
      depth: 0,
      req,
    })
    return { ok: true, versionId: Number(version.id), number: Number((version as { number?: number }).number ?? 1) }
  })
}

/** Adds file ids to a version inside a transaction, enforcing `maxFiles`. */
export async function addFilesToVersion(
  payload: Payload,
  versionId: number,
  fileIds: number[],
  maxFiles = 500,
): Promise<LifecycleResult> {
  return inTransaction(payload, async (req) => {
    const version = await payload.findByID({ collection: 'versions', id: versionId, depth: 0, req }).catch(() => null)
    if (!version) return { ok: false, error: 'That version does not exist.' }
    const next = [...new Set([...filesOf(version), ...fileIds])]
    if (next.length > maxFiles) return { ok: false, error: `A version can hold up to ${maxFiles} files.` }
    await payload.update({ collection: 'versions', id: version.id, data: { files: next }, depth: 0, req })
    return { ok: true }
  })
}

/** Removes a file from a version unless a current publish record references it. */
export async function removeFileFromVersion(payload: Payload, versionId: number, fileId: number): Promise<LifecycleResult> {
  return inTransaction(payload, async (req) => {
    const version = await payload.findByID({ collection: 'versions', id: versionId, depth: 0, req }).catch(() => null)
    if (!version) return { ok: false, error: 'That version does not exist.' }
    const pub = await payload.count({
      collection: 'publishes',
      where: { and: [{ version: { equals: version.id } }, { file: { equals: fileId } }, { status: { equals: 'current' } }] },
      req,
    })
    if (pub.totalDocs > 0) return { ok: false, error: 'This file is published from this version, so it stays in it.' }
    await payload.update({
      collection: 'versions',
      id: version.id,
      data: { files: filesOf(version).filter((f) => f !== fileId) },
      depth: 0,
      req,
    })
    return { ok: true }
  })
}

/** All note ids targeting `relationTo` in `ids`, plus every nested reply under them. */
async function noteIdsOn(
  payload: Payload,
  req: PayloadRequest | undefined,
  relationTo: 'assets' | 'versions' | 'tasks',
  ids: number[],
): Promise<number[]> {
  if (ids.length === 0) return []
  const found = new Set<number>()
  let level: number[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'notes',
      where: { and: [{ 'target.relationTo': { equals: relationTo } }, { 'target.value': { in: ids.slice(i, i + CHUNK) } }] },
      limit: 0,
      pagination: false,
      depth: 0,
      select: {},
      req,
    })
    for (const doc of res.docs) level.push(Number(doc.id))
  }
  while (level.length) {
    level = level.filter((n) => !found.has(n))
    for (const n of level) found.add(n)
    if (level.length === 0) break
    const nextLevel: number[] = []
    for (let i = 0; i < level.length; i += CHUNK) {
      const res = await payload.find({
        collection: 'notes',
        where: { parent: { in: level.slice(i, i + CHUNK) } },
        limit: 0,
        pagination: false,
        depth: 0,
        select: {},
        req,
      })
      for (const doc of res.docs) nextLevel.push(Number(doc.id))
    }
    level = nextLevel
  }
  return [...found]
}

const tagKeys = (versionIds: number[], asset: number | null) => [
  ...versionIds.map((v) => `versions:${v}`),
  ...(asset !== null ? [`assets:${asset}`] : []),
]

/** Counts everything removed alongside `versionIds` and optional `asset` inside `req`. */
export async function gatherDeleteFacts(
  payload: Payload,
  req: PayloadRequest | undefined,
  versionIds: number[],
  asset: number | null,
): Promise<{ facts: DeleteFacts; noteIds: number[]; keys: string[] }> {
  const some = versionIds.length > 0
  const keys = tagKeys(versionIds, asset)
  const [reviews, publishes, tasks, assetNotes, versionNotes, assignments, overrides] = await Promise.all([
    some ? payload.count({ collection: 'version-reviews', where: { version: { in: versionIds } }, req }) : { totalDocs: 0 },
    some ? payload.count({ collection: 'publishes', where: { version: { in: versionIds } }, req }) : { totalDocs: 0 },
    payload.count({
      collection: 'tasks',
      where: { or: [...(asset !== null ? [{ asset: { equals: asset } }] : []), ...(some ? [{ version: { in: versionIds } }] : [])] },
      req,
    }),
    asset !== null ? noteIdsOn(payload, req, 'assets', [asset]) : Promise.resolve([]),
    noteIdsOn(payload, req, 'versions', versionIds),
    keys.length ? payload.count({ collection: 'tag-assignments', where: { targetKey: { in: keys } }, req }) : { totalDocs: 0 },
    keys.length ? payload.count({ collection: 'tag-overrides', where: { targetKey: { in: keys } }, req }) : { totalDocs: 0 },
  ])
  const noteIds = [...new Set([...assetNotes, ...versionNotes])]
  const facts: DeleteFacts = {
    versions: versionIds.length,
    reviews: reviews.totalDocs,
    publishes: publishes.totalDocs,
    notes: noteIds.length,
    tags: assignments.totalDocs + overrides.totalDocs,
    tasks: tasks.totalDocs,
  }
  return { facts, noteIds, keys }
}

/** Dry-run count preview of what deleting `asset` or `version` removes. */
export async function deleteFacts(payload: Payload, kind: 'asset' | 'version', id: number): Promise<DeleteFacts | null> {
  if (kind === 'version') return (await gatherDeleteFacts(payload, undefined, [id], null)).facts
  const versions = await payload.find({ collection: 'versions', where: { asset: { equals: id } }, limit: 0, pagination: false, depth: 0, select: {} })
  return (await gatherDeleteFacts(payload, undefined, versions.docs.map((v) => Number(v.id)), id)).facts
}

async function unlinkTasks(payload: Payload, req: PayloadRequest, where: Where, field: 'asset' | 'version') {
  const done = await payload.update({ collection: 'tasks', where, data: { [field]: null }, depth: 0, req })
  if (done.errors.length) throw new Error('Could not unlink the tasks.')
}

async function deleteNotesAndSelfRefs(payload: Payload, req: PayloadRequest, noteIds: number[]): Promise<void> {
  if (!noteIds.length) return
  const db = await txDb(payload, req as { transactionID?: string | number | Promise<string | number> })
  for (let i = 0; i < noteIds.length; i += CHUNK) {
    const idsSql = numList(noteIds.slice(i, i + CHUNK))
    await db.run(sql`UPDATE notes SET parent_id = NULL WHERE id IN (${idsSql}) OR parent_id IN (${idsSql})`)
  }
  for (let i = 0; i < noteIds.length; i += CHUNK) {
    const idsSql = numList(noteIds.slice(i, i + CHUNK))
    await db.run(sql`DELETE FROM notes WHERE id IN (${idsSql})`)
  }
}

async function deletePublishesAndSupersedes(payload: Payload, req: PayloadRequest, versionIds: number[]): Promise<void> {
  if (!versionIds.length) return
  const db = await txDb(payload, req as { transactionID?: string | number | Promise<string | number> })
  for (let i = 0; i < versionIds.length; i += CHUNK) {
    const verSql = numList(versionIds.slice(i, i + CHUNK))
    const pubRows = await db.all<{ id: number }>(sql`SELECT id FROM publishes WHERE version_id IN (${verSql})`)
    const pubIds = pubRows.map((r) => Number(r.id))
    for (let p = 0; p < pubIds.length; p += CHUNK) {
      const pubSql = numList(pubIds.slice(p, p + CHUNK))
      await db.run(sql`UPDATE publishes SET supersedes_id = NULL WHERE id IN (${pubSql}) OR supersedes_id IN (${pubSql})`)
      await db.run(sql`DELETE FROM publishes WHERE id IN (${pubSql})`)
    }
  }
}

async function removeVersions(payload: Payload, req: PayloadRequest, ids: number[], noteIds: number[], keys: string[]) {
  await deleteNotesAndSelfRefs(payload, req, noteIds)
  if (keys.length) {
    for (const collection of ['tag-assignments', 'tag-overrides'] as const) {
      await payload.db.deleteMany({ collection, where: { targetKey: { in: keys } }, req })
    }
  }
  if (ids.length === 0) return
  await payload.db.deleteMany({ collection: 'version-reviews', where: { version: { in: ids } }, req })
  await deletePublishesAndSupersedes(payload, req, ids)
  await unlinkTasks(payload, req, { version: { in: ids } }, 'version')
  await payload.db.deleteMany({ collection: 'versions', where: { id: { in: ids } }, req })
}

/** Deletes a single version if `seen` still matches current database counts. */
export async function deleteVersion(payload: Payload, vid: number, seen?: DeleteFacts): Promise<EntityDeleteResult> {
  const version = await payload.findByID({ collection: 'versions', id: vid, depth: 0, select: { asset: true } }).catch(() => null)
  if (!version) return { ok: false, error: 'That version does not exist.' }
  const changed = await inTransaction(payload, async (req) => {
    const { facts, noteIds, keys } = await gatherDeleteFacts(payload, req, [vid], null)
    if (!sameFacts(facts, seen)) return true
    await removeVersions(payload, req, [vid], noteIds, keys)
    return false
  })
  if (changed) return { ok: false, error: CHANGED }
  return { ok: true, assetId: Number(version.asset) }
}

/** Deletes an asset and all its versions if `seen` still matches current database counts. */
export async function deleteAsset(payload: Payload, aid: number, seen?: DeleteFacts): Promise<EntityDeleteResult> {
  const asset = await payload.findByID({ collection: 'assets', id: aid, depth: 0, select: {} }).catch(() => null)
  if (!asset) return { ok: false, error: 'That asset does not exist.' }
  const changed = await inTransaction(payload, async (req) => {
    const versions = await payload.find({ collection: 'versions', where: { asset: { equals: aid } }, limit: 0, pagination: false, depth: 0, select: {}, req })
    const ids = versions.docs.map((v) => Number(v.id))
    const { facts, noteIds, keys } = await gatherDeleteFacts(payload, req, ids, aid)
    if (!sameFacts(facts, seen)) return true
    await removeVersions(payload, req, ids, noteIds, keys)
    await unlinkTasks(payload, req, { asset: { equals: aid } }, 'asset')
    await payload.db.deleteMany({ collection: 'assets', where: { id: { equals: aid } }, req })
    return false
  })
  if (changed) return { ok: false, error: CHANGED }
  return { ok: true, assetId: null }
}

/** Counts every tracked entity belonging to `projectId`. */
export async function projectCountsFor(payload: Payload, projectId: number, req?: PayloadRequest): Promise<ProjectCounts> {
  const countOf = async (collection: 'assets' | 'folder-sources' | 'tasks' | 'milestones' | 'task-labels' | 'task-connections' | 'tags') =>
    (await payload.count({ collection, where: { project: { equals: projectId } }, req })).totalDocs
  const [assets, folders, tasks, milestones, labels, connections, tags, versions] = await Promise.all([
    countOf('assets'),
    countOf('folder-sources'),
    countOf('tasks'),
    countOf('milestones'),
    countOf('task-labels'),
    countOf('task-connections'),
    countOf('tags'),
    payload.count({ collection: 'versions', where: { 'asset.project': { equals: projectId } }, req }).then((r) => r.totalDocs),
  ])
  return { assets, versions, folders, tasks, milestones, labels, connections, tags }
}

/** Returns every project alongside its tracked counts for Settings > Local projects. */
export async function projectOverviewData(
  payload: Payload,
  current: number,
): Promise<{ projects: { id: number; name: string; counts: ProjectCounts }[]; current: number }> {
  const res = await payload.find({ collection: 'projects', sort: 'name', limit: 200, depth: 0, select: { name: true } })
  const projects = await Promise.all(
    res.docs.map(async (p) => {
      const id = Number(p.id)
      return { id, name: String(p.name), counts: await projectCountsFor(payload, id) }
    }),
  )
  return { projects, current }
}

/**
 * Deletes a project and all of its GameGrid-tracked children in one transaction:
 * - Preserves folder sources by setting `project = null` (Unassigned); never touches disk files.
 * - Revokes local GitHub grants before starting the transaction without modifying remote issues/repos.
 * - Leaves `Projects.ts` `refuseWhileTracked` intact so any uncleaned FK fails loudly.
 * - If deleting the last project, automatically creates a fresh empty `"My project"` and re-points profiles.
 */
export async function reallyDeleteProject(
  payload: Payload,
  projectId: number,
  opts?: {
    expectedName?: string
    seen?: ProjectCounts
    revokeConnection?: (conn: Record<string, unknown>) => Promise<void>
  },
): Promise<ReallyDeleteProjectResult> {
  const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => null)
  if (!project) return { ok: false, error: 'That project does not exist.' }

  const [allCount, initialCounts] = await Promise.all([
    payload.count({ collection: 'projects' }),
    projectCountsFor(payload, projectId),
  ])
  const isLast = allCount.totalDocs <= 1
  const isEmpty = Object.values(initialCounts).every((n) => n === 0)
  if ((!isEmpty || isLast) && opts?.expectedName?.trim() !== String(project.name ?? '').trim()) {
    return { ok: false, error: 'Type the exact project name to confirm deletion.' }
  }

  // Revoke local tracker grants before the database transaction so network/IPC never holds the writer lock.
  if (opts?.revokeConnection) {
    const conns = await payload.find({ collection: 'task-connections', where: { project: { equals: projectId } }, limit: 200, depth: 0 })
    for (const c of conns.docs) {
      await opts.revokeConnection(c as unknown as Record<string, unknown>).catch(() => undefined)
    }
  }

  const outcome = await inTransaction(payload, async (req) => {
    const existing = await payload.findByID({ collection: 'projects', id: projectId, depth: 0, req }).catch(() => null)
    if (!existing) return { missing: true as const }
    if (opts?.seen) {
      const liveCounts = await projectCountsFor(payload, projectId, req)
      if (!sameProjectCounts(liveCounts, opts.seen)) return { changed: true as const }
    }

    const db = await txDb(payload, req as { transactionID?: string | number | Promise<string | number> })

    // 1. Folder sources become Unassigned (`project_id = NULL`); indexed files and disk folders stay untouched.
    await db.run(sql`UPDATE folder_sources SET project_id = NULL WHERE project_id = ${projectId}`)

    // 2. Gather project-owned entity ids inside the transaction.
    const connIds = (await db.all<{ id: number }>(sql`SELECT id FROM task_connections WHERE project_id = ${projectId}`)).map((r) => Number(r.id))
    const taskIds = (await db.all<{ id: number }>(sql`SELECT id FROM tasks WHERE project_id = ${projectId}`)).map((r) => Number(r.id))
    const assetIds = (await db.all<{ id: number }>(sql`SELECT id FROM assets WHERE project_id = ${projectId}`)).map((r) => Number(r.id))
    const versionIds: number[] = []
    for (let i = 0; i < assetIds.length; i += CHUNK) {
      const aSql = numList(assetIds.slice(i, i + CHUNK))
      const vRows = await db.all<{ id: number }>(sql`SELECT id FROM versions WHERE asset_id IN (${aSql})`)
      for (const r of vRows) versionIds.push(Number(r.id))
    }
    const tagIds = (await db.all<{ id: number }>(sql`SELECT id FROM tags WHERE project_id = ${projectId}`)).map((r) => Number(r.id))
    const auditRunIds = (await db.all<{ id: number }>(sql`SELECT id FROM audit_runs WHERE project = ${String(projectId)}`)).map((r) => Number(r.id))

    // 3. Remove tracker sync rows in FK-safe order BEFORE deleting tasks or notes.
    for (let i = 0; i < connIds.length; i += CHUNK) {
      const cSql = numList(connIds.slice(i, i + CHUNK))
      const linkIds = (await db.all<{ id: number }>(sql`SELECT id FROM task_links WHERE connection_id IN (${cSql})`)).map((r) => Number(r.id))
      for (let l = 0; l < linkIds.length; l += CHUNK) {
        await db.run(sql`DELETE FROM task_link_comments WHERE link_id IN (${numList(linkIds.slice(l, l + CHUNK))})`)
      }
      await db.run(sql`DELETE FROM task_links WHERE connection_id IN (${cSql})`)
      await db.run(sql`DELETE FROM remote_items WHERE connection_id IN (${cSql})`)
      await db.run(sql`DELETE FROM task_connections WHERE id IN (${cSql})`)
    }
    for (let i = 0; i < taskIds.length; i += CHUNK) {
      const tSql = numList(taskIds.slice(i, i + CHUNK))
      const linkIds = (await db.all<{ id: number }>(sql`SELECT id FROM task_links WHERE task_id IN (${tSql})`)).map((r) => Number(r.id))
      for (let l = 0; l < linkIds.length; l += CHUNK) {
        await db.run(sql`DELETE FROM task_link_comments WHERE link_id IN (${numList(linkIds.slice(l, l + CHUNK))})`)
      }
      await db.run(sql`DELETE FROM task_links WHERE task_id IN (${tSql})`)
    }

    // 4. Collect and delete all notes (+ reply threads) targeting the project's assets, versions, or tasks.
    const [assetNotes, versionNotes, taskNotes] = await Promise.all([
      noteIdsOn(payload, req, 'assets', assetIds),
      noteIdsOn(payload, req, 'versions', versionIds),
      noteIdsOn(payload, req, 'tasks', taskIds),
    ])
    const allNotes = [...new Set([...assetNotes, ...versionNotes, ...taskNotes])]
    await deleteNotesAndSelfRefs(payload, req, allNotes)

    // 5. Delete tag assignments/overrides for removed assets/versions or project-scoped tags.
    const keys = [...assetIds.map((id) => `assets:${id}`), ...versionIds.map((id) => `versions:${id}`)]
    for (let i = 0; i < keys.length; i += CHUNK) {
      const kSql = strList(keys.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM tag_assignments WHERE target_key IN (${kSql})`)
      await db.run(sql`DELETE FROM tag_overrides WHERE target_key IN (${kSql})`)
    }
    for (let i = 0; i < tagIds.length; i += CHUNK) {
      const tgSql = numList(tagIds.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM tag_assignments WHERE tag_id IN (${tgSql})`)
      await db.run(sql`DELETE FROM tag_overrides WHERE tag_id IN (${tgSql})`)
    }

    // 6. Delete version reviews and publishes (nulling supersedes_id self-references first).
    for (let i = 0; i < versionIds.length; i += CHUNK) {
      await db.run(sql`DELETE FROM version_reviews WHERE version_id IN (${numList(versionIds.slice(i, i + CHUNK))})`)
    }
    await deletePublishesAndSupersedes(payload, req, versionIds)

    // 7. Delete tasks, milestones, task labels, versions, assets, project tags, and audits.
    for (let i = 0; i < taskIds.length; i += CHUNK) {
      await db.run(sql`DELETE FROM tasks_rels WHERE parent_id IN (${numList(taskIds.slice(i, i + CHUNK))})`)
    }
    await db.run(sql`DELETE FROM tasks WHERE project_id = ${projectId}`)
    await db.run(sql`DELETE FROM milestones WHERE project_id = ${projectId}`)
    await db.run(sql`DELETE FROM task_labels WHERE project_id = ${projectId}`)
    await db.run(sql`DELETE FROM playlists WHERE project_id = ${projectId}`)

    for (let i = 0; i < versionIds.length; i += CHUNK) {
      const vSql = numList(versionIds.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM versions_rels WHERE parent_id IN (${vSql})`)
      await db.run(sql`DELETE FROM versions WHERE id IN (${vSql})`)
    }
    for (let i = 0; i < assetIds.length; i += CHUNK) {
      const aSql = numList(assetIds.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM assets_rels WHERE parent_id IN (${aSql})`)
      await db.run(sql`DELETE FROM assets WHERE id IN (${aSql})`)
    }
    await db.run(sql`DELETE FROM tags WHERE project_id = ${projectId}`)

    for (let i = 0; i < auditRunIds.length; i += CHUNK) {
      const rSql = numList(auditRunIds.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM audit_run_chunks WHERE run_id IN (${rSql})`)
      await db.run(sql`DELETE FROM audit_runs WHERE id IN (${rSql})`)
    }

    // 8. Delete via Payload so Projects.ts `refuseWhileTracked` stays active as the safety net.
    await payload.delete({ collection: 'projects', id: projectId, req })

    // 9. Ensure at least one project always exists: recreate empty "My project" when the last was deleted.
    const remaining = await payload.find({ collection: 'projects', sort: 'id', limit: 1, depth: 0, select: { name: true }, req })
    let nextProjectId: number
    let recreatedDefault = false
    if (remaining.docs[0]) {
      nextProjectId = Number(remaining.docs[0].id)
    } else {
      const created = await payload.create({ collection: 'projects', data: { name: DEFAULT_PROJECT_NAME }, depth: 0, req })
      nextProjectId = Number(created.id)
      recreatedDefault = true
    }

    // 10. Re-point any profile that had this project selected.
    const profiles = await payload.find({ collection: 'profiles', limit: 0, pagination: false, depth: 0, req })
    const { parsePrefs } = await import('../prefs/schema')
    for (const prof of profiles.docs) {
      const prefs = parsePrefs((prof as { preferences?: unknown }).preferences)
      if (prefs.currentProject === projectId || (recreatedDefault && prefs.currentProject === null)) {
        await payload.update({
          collection: 'profiles',
          id: prof.id,
          data: { preferences: { ...prefs, currentProject: nextProjectId } as never },
          depth: 0,
          req,
        })
      }
    }

    return { ok: true as const, nextProjectId, recreatedDefault }
  })

  if ('missing' in outcome) return { ok: false, error: 'That project does not exist.' }
  if ('changed' in outcome) return { ok: false, error: CHANGED }
  return { ok: true, id: projectId, nextProjectId: outcome.nextProjectId, recreatedDefault: outcome.recreatedDefault }
}
