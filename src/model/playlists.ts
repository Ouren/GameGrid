/**
 * Domain helpers for Review Queue Playlists (`playlists`): ordered manual lists and dynamic queries
 * resolved via `buildVersionsWhere`.
 */
import type { Payload } from 'payload'

import { versionFilterSchema, type VersionFilter } from './filterSchema'
import { chunked } from './tx'
import { buildVersionsWhere } from './versionQuery'

export const MAX_PLAYLIST_VERSIONS = 500
export const MAX_DYNAMIC_PLAYLIST_RESULTS = 200

export interface PlaylistView {
  id: number
  projectId: number
  name: string
  description?: string
  kind: 'manual' | 'dynamic'
  versionIds: number[]
  filter?: VersionFilter | null
  createdById?: number | null
  updatedAt: string
}

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

function toPlaylistView(doc: Record<string, unknown>): PlaylistView {
  const parsedFilter = doc.filter != null ? versionFilterSchema.safeParse(doc.filter) : null
  const rawIds = Array.isArray(doc.versionIds) ? doc.versionIds : []
  return {
    id: Number(doc.id),
    projectId: idOf(doc.project),
    name: String(doc.name ?? 'Untitled queue'),
    ...(typeof doc.description === 'string' && doc.description.trim() ? { description: doc.description.trim() } : {}),
    kind: doc.kind === 'dynamic' ? 'dynamic' : 'manual',
    versionIds: rawIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0),
    filter: parsedFilter?.success ? parsedFilter.data : null,
    createdById: doc.createdBy != null ? idOf(doc.createdBy) : null,
    updatedAt: String(doc.updatedAt ?? ''),
  }
}

/** Resolves version IDs for either a manual playlist (preserving order) or a dynamic filter query. */
export async function resolvePlaylistVersions(
  payload: Payload,
  playlist: {
    projectId: number
    kind: 'manual' | 'dynamic'
    versionIds?: readonly number[]
    filter?: VersionFilter | null
  },
): Promise<number[]> {
  if (playlist.kind === 'manual') {
    const ordered = [...new Set((playlist.versionIds ?? []).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(
      0,
      MAX_PLAYLIST_VERSIONS,
    )
    if (!ordered.length) return []
    const valid = new Set<number>()
    for (const part of chunked(ordered)) {
      const built = await buildVersionsWhere(payload, { projectId: playlist.projectId, versionIds: part })
      if (built.empty || !built.where) continue
      const res = await payload.find({
        collection: 'versions',
        where: built.where,
        select: { number: true },
        limit: part.length,
        pagination: false,
        depth: 0,
      })
      for (const d of res.docs) valid.add(Number(d.id))
    }
    return ordered.filter((id) => valid.has(id))
  }

  const built = await buildVersionsWhere(payload, {
    projectId: playlist.projectId,
    review: playlist.filter?.review,
    q: playlist.filter?.q,
    assetType: playlist.filter?.assetType,
  })
  if (built.empty || !built.where) return []
  const res = await payload.find({
    collection: 'versions',
    where: built.where,
    sort: '-id',
    select: { number: true },
    limit: MAX_DYNAMIC_PLAYLIST_RESULTS,
    pagination: false,
    depth: 0,
  })
  return res.docs.map((d) => Number(d.id))
}

export async function listProjectPlaylists(payload: Payload, projectId: number): Promise<PlaylistView[]> {
  const res = await payload.find({
    collection: 'playlists',
    where: { project: { equals: Number(projectId) } },
    sort: '-updatedAt',
    limit: 200,
    pagination: false,
    depth: 0,
  })
  return (res.docs as unknown as Record<string, unknown>[]).map(toPlaylistView)
}

export async function getPlaylist(payload: Payload, id: number): Promise<PlaylistView | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const doc = await payload
    .findByID({ collection: 'playlists', id, depth: 0 })
    .catch(() => null)
  return doc ? toPlaylistView(doc as unknown as Record<string, unknown>) : null
}

export async function createPlaylist(
  payload: Payload,
  input: {
    projectId: number
    name: string
    description?: string
    kind: 'manual' | 'dynamic'
    versionIds?: readonly number[]
    filter?: VersionFilter | null
    createdById?: number | null
  },
): Promise<PlaylistView> {
  const doc = await payload.create({
    collection: 'playlists',
    data: {
      project: Number(input.projectId),
      name: input.name.trim(),
      ...(input.description?.trim() ? { description: input.description.trim().slice(0, 1000) } : {}),
      kind: input.kind,
      versionIds: input.kind === 'manual' ? [...new Set((input.versionIds ?? []).filter((n) => Number.isSafeInteger(n) && n > 0))] : [],
      filter: input.kind === 'dynamic' ? (input.filter ?? {}) : null,
      ...(input.createdById ? { createdBy: Number(input.createdById) } : {}),
    } as never,
    depth: 0,
  })
  return toPlaylistView(doc as unknown as Record<string, unknown>)
}

export async function deletePlaylist(payload: Payload, id: number): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id <= 0) return false
  try {
    await payload.delete({ collection: 'playlists', id })
    return true
  } catch {
    return false
  }
}
