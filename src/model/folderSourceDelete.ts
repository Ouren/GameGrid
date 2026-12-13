/**
 * Safe folder-source removal (dry-run preview + confirmed cascade cleanup of GameGrid's own DB).
 * Stops the source's watcher and active scan first (outside any DB transaction to avoid deadlocks),
 * removes all indexed/derived records owned by that source, strips removed file IDs from preserved
 * assets, versions (including thumbnails), and tasks, resets cached file mounts, and NEVER touches
 * anything on disk. Server only.
 */
import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'

import { projectMovesSettled } from '../audits/projectMove'
import { markRunsStale } from '../audits/run'
import { browserInvalidate } from '../components/app/browserActions'
import { rowReader } from '../lib/pagedRows'
import { stopFolderSource } from '../runtime'
import { resetSharedFileAccess } from '../runtime/shared'
import { CHUNK, inTransaction, txDb } from './tx'

export interface FolderSourceRemoveCounts {
  files: number
  gitRepos: number
  linkedAssets: number
  linkedVersions: number
  linkedTasks: number
}

export interface FolderSourceRemovePreview extends FolderSourceRemoveCounts {
  sourceId: number
  name: string
}

export interface FolderSourceRemoveResult {
  removed: true
  sourceId: number
  counts: FolderSourceRemoveCounts
}

const numList = (ids: readonly number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `)
const strList = (xs: readonly string[]) => sql.join(xs.map((s) => sql`${s}`), sql`, `)

function projectIdOf(v: unknown): string | null {
  const id = v && typeof v === 'object' ? (v as { id?: string | number }).id : v
  return id === undefined || id === null || id === '' ? null : String(id)
}

/** Dry-run preview of what removing `sourceId` will clean up from GameGrid's database. Returns null if not found. */
export async function previewFolderSourceRemoval(payload: Payload, sourceId: number): Promise<FolderSourceRemovePreview | null> {
  const doc = (await payload.findByID({ collection: 'folder-sources', id: sourceId, depth: 0, disableErrors: true })) as
    | (Record<string, unknown> & { id: number; name?: string })
    | null
  if (!doc) return null
  const sid = String(doc.id)
  const db = rowReader(payload)

  const [filesRow] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM files WHERE source_id = ${sid}`)
  const [gitRow] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM git_repos WHERE source_id = ${sid}`)
  const [assetsRow] = await db.all<{ n: number }>(
    sql`SELECT count(DISTINCT r.parent_id) AS n FROM assets_rels r JOIN files f ON f.id = r.files_id WHERE r.path = 'files' AND f.source_id = ${sid}`,
  )
  const [versionsRow] = await db.all<{ n: number }>(
    sql`SELECT count(DISTINCT v_id) AS n FROM (
          SELECT r.parent_id AS v_id FROM versions_rels r JOIN files f ON f.id = r.files_id WHERE r.path = 'files' AND f.source_id = ${sid}
          UNION
          SELECT v.id AS v_id FROM versions v JOIN files f ON f.id = v.thumbnail_id WHERE f.source_id = ${sid}
        )`,
  )
  const [tasksRow] = await db.all<{ n: number }>(
    sql`SELECT count(DISTINCT r.parent_id) AS n FROM tasks_rels r JOIN files f ON f.id = r.files_id WHERE r.path = 'files' AND f.source_id = ${sid}`,
  )

  return {
    sourceId: Number(doc.id),
    name: String(doc.name ?? ''),
    files: Number(filesRow?.n ?? 0),
    gitRepos: Number(gitRow?.n ?? 0),
    linkedAssets: Number(assetsRow?.n ?? 0),
    linkedVersions: Number(versionsRow?.n ?? 0),
    linkedTasks: Number(tasksRow?.n ?? 0),
  }
}

/**
 * Safely removes a folder source from GameGrid:
 * 1. Stops the source's watcher and active scan (outside any transaction).
 * 2. Deletes all indexed DB rows owned by the source (`files`, `file-metadata`, `file-events`,
 *    `file-references`, `file-keys`, `clip-links`, `tag-assignments`, `tag-overrides`, `publishes`,
 *    `audit-waivers`, `git-repos`, `git-commits`) and strips removed file IDs from `assets`, `versions`,
 *    and `tasks` while preserving those entities.
 * 3. Resets shared file mounts and marks the former project's audit runs stale.
 * Never touches user files on disk.
 */
export async function removeFolderSource(payload: Payload, sourceId: number): Promise<FolderSourceRemoveResult | null> {
  const existing = (await payload.findByID({ collection: 'folder-sources', id: sourceId, depth: 0, disableErrors: true })) as
    | (Record<string, unknown> & { id: number; project?: unknown })
    | null
  if (!existing) return null
  const projectId = projectIdOf(existing.project)

  // Stop watcher/active scan and wait for any queued project-move job BEFORE starting the DB transaction.
  await stopFolderSource(sourceId)
  await projectMovesSettled()

  const preview = await previewFolderSourceRemoval(payload, sourceId)
  if (!preview) return null

  const sid = String(sourceId)
  await inTransaction(payload, async (req) => {
    const db = await txDb(payload, req as { transactionID?: string | number | Promise<string | number> })

    const fileRows = await db.all<{ id: number }>(sql`SELECT id FROM files WHERE source_id = ${sid}`)
    const fileIds = fileRows.map((r) => Number(r.id))
    const repoRows = await db.all<{ id: number }>(sql`SELECT id FROM git_repos WHERE source_id = ${sid}`)
    const repoIds = repoRows.map((r) => Number(r.id))

    for (let i = 0; i < fileIds.length; i += CHUNK) {
      const chunkIds = fileIds.slice(i, i + CHUNK)
      const chunkStrs = chunkIds.map(String)
      const targetKeys = chunkStrs.map((id) => `files:${id}`)
      const idsSql = numList(chunkIds)
      const strsSql = strList(chunkStrs)
      const keysSql = strList(targetKeys)

      // Preserve assets, versions, and tasks: only strip links to removed files.
      await db.run(sql`DELETE FROM assets_rels WHERE path = 'files' AND files_id IN (${idsSql})`)
      await db.run(sql`DELETE FROM versions_rels WHERE path = 'files' AND files_id IN (${idsSql})`)
      await db.run(sql`UPDATE versions SET thumbnail_id = NULL WHERE thumbnail_id IN (${idsSql})`)
      await db.run(sql`DELETE FROM tasks_rels WHERE path = 'files' AND files_id IN (${idsSql})`)

      // Clean publishes (nulling self-references first so supersedes_id never violates FK).
      const pubRows = await db.all<{ id: number }>(sql`SELECT id FROM publishes WHERE file_id IN (${idsSql})`)
      for (let p = 0; p < pubRows.length; p += CHUNK) {
        const pubIdsSql = numList(pubRows.slice(p, p + CHUNK).map((row) => Number(row.id)))
        await db.run(sql`UPDATE publishes SET supersedes_id = NULL WHERE supersedes_id IN (${pubIdsSql})`)
        await db.run(sql`DELETE FROM publishes WHERE id IN (${pubIdsSql})`)
      }

      // Clean per-file derived/indexed collections.
      await db.run(sql`DELETE FROM file_metadata WHERE file_record_id IN (${strsSql})`)
      await db.run(sql`DELETE FROM file_events WHERE file_record_id IN (${strsSql})`)
      await db.run(sql`DELETE FROM file_references WHERE source_file_id IN (${strsSql})`)
      await db.run(sql`UPDATE file_references SET target_file_id = NULL, via = NULL, ambiguous = 0 WHERE target_file_id IN (${strsSql})`)
      await db.run(sql`DELETE FROM file_keys WHERE writer_file_id IN (${strsSql})`)
      await db.run(sql`UPDATE file_keys SET owner_file_id = NULL WHERE owner_file_id IN (${strsSql})`)
      await db.run(sql`DELETE FROM clip_links WHERE model_id IN (${strsSql}) OR clip_file_id IN (${strsSql})`)
      await db.run(sql`DELETE FROM tag_assignments WHERE target_key IN (${keysSql})`)
      await db.run(sql`DELETE FROM tag_overrides WHERE target_key IN (${keysSql})`)
      await db.run(sql`DELETE FROM audit_waivers WHERE file_id IN (${strsSql})`)

      // An admin edit lock (payload_locked_documents_rels) holds a foreign key to the file it locks.
      await db.run(sql`DELETE FROM payload_locked_documents_rels WHERE files_id IN (${idsSql})`)

      // Finally remove the file rows themselves.
      await db.run(sql`DELETE FROM files WHERE id IN (${idsSql})`)
    }

    // Any remaining file-events rows recorded under this sourceId directly.
    await db.run(sql`DELETE FROM file_events WHERE source_id = ${sid}`)

    // Remove git commits and git repos belonging to this source.
    for (let i = 0; i < repoIds.length; i += CHUNK) {
      const chunkRepos = numList(repoIds.slice(i, i + CHUNK))
      await db.run(sql`DELETE FROM git_commits WHERE repo_id IN (${chunkRepos})`)
      await db.run(sql`DELETE FROM git_repos WHERE id IN (${chunkRepos})`)
    }

    // Delete the folder-sources document itself inside the same transaction (after dropping any admin edit
    // lock on it: payload_locked_documents_rels.folder_sources_id is a foreign key).
    await db.run(sql`DELETE FROM payload_locked_documents_rels WHERE folder_sources_id = ${sourceId}`)
    await payload.delete({ collection: 'folder-sources', id: sourceId, req, overrideAccess: true })
  })

  await resetSharedFileAccess()
  // The file browser's cached row list still holds the removed files.
  await browserInvalidate()
  if (projectId) await markRunsStale(payload, projectId).catch(() => undefined)

  return {
    removed: true,
    sourceId,
    counts: {
      files: preview.files,
      gitRepos: preview.gitRepos,
      linkedAssets: preview.linkedAssets,
      linkedVersions: preview.linkedVersions,
      linkedTasks: preview.linkedTasks,
    },
  }
}
