/**
 * Idempotent 1-click Built-in Demo Project loader/seeder (`Starforge Arena (Demo)`).
 * Materializes the synthetic Godot 4 project on disk via `src/storage/demoProject.ts`,
 * creates or reuses the project + folder source, scans and indexes metadata and
 * dependency graph edges immediately, and seeds sample assets, versions, a review
 * playlist, and tasks. Never imports `node:fs`.
 */
import type { Payload } from 'payload'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model/folderSources'
import { DEMO_PATHS } from '@/model/demoManifest'
import { createPlaylist } from '@/model/playlists'
import { relinkUnresolved } from '@/model/references'
import { setReviewStatus } from '@/model/review'
import { sharedCache } from '@/runtime/shared'
import { createFileAccess, currentOs, localAdapter } from '@/storage'
import type { CacheStore } from '@/storage'
import { materializeDemoProject, type DemoProjectOptions } from '@/storage/demoProject'
import { docFromPlainText } from '@/tasks/validate'

export const DEMO_PROJECT_NAME = 'Starforge Arena (Demo)'
export const DEMO_PROJECT_DESCRIPTION = 'Built-in sample Godot 4 project with textures, a 3D crate model, material links, audio, a missing texture reference, and review items.'
export const DEMO_SOURCE_NAME = 'Starforge Arena'
export const DEMO_PLAYLIST_NAME = 'Vertical Slice Review'

export interface LoadDemoProjectResult {
  ok: true
  projectId: number
  projectName: string
  sourceId: string
  created: boolean
  fileCount: number
}

const noopCache: CacheStore = {
  async put() {},
  async get() {
    return null
  },
  async has() {
    return false
  },
  async delete() {},
}

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id?: number | string }).id : v)

async function ensureAsset(
  payload: Payload,
  projectId: number,
  name: string,
  assetType: 'prop' | 'environment',
  status: 'review' | 'approved',
  fileIds: number[],
): Promise<number> {
  const existing = await payload.find({
    collection: 'assets',
    where: { and: [{ project: { equals: projectId } }, { name: { equals: name } }] },
    limit: 1,
    depth: 0,
  })
  if (existing.docs[0]) return Number(existing.docs[0].id)
  const created = await payload.create({
    collection: 'assets',
    data: {
      project: projectId,
      name,
      assetType,
      status,
      ...(fileIds.length ? { files: fileIds } : {}),
    } as never,
    depth: 0,
  })
  return Number(created.id)
}

async function ensureFirstVersion(
  payload: Payload,
  assetId: number,
  description: string,
  fileIds: number[],
  thumbnailId?: number,
): Promise<{ id: number; created: boolean }> {
  const existing = await payload.find({
    collection: 'versions',
    where: { asset: { equals: assetId } },
    sort: 'number',
    limit: 1,
    depth: 0,
  })
  if (existing.docs[0]) return { id: Number(existing.docs[0].id), created: false }
  const created = await payload.create({
    collection: 'versions',
    data: {
      asset: assetId,
      description,
      ...(fileIds.length ? { files: fileIds } : {}),
      ...(thumbnailId ? { thumbnail: thumbnailId } : {}),
    } as never,
    depth: 0,
  })
  return { id: Number(created.id), created: true }
}

async function ensureTask(
  payload: Payload,
  projectId: number,
  input: {
    title: string
    status: 'todo' | 'in-progress'
    priority: 'low' | 'medium' | 'high'
    description: string
    assetId?: number
    versionId?: number
    fileIds?: number[]
  },
): Promise<void> {
  const existing = await payload.find({
    collection: 'tasks',
    where: { and: [{ project: { equals: projectId } }, { title: { equals: input.title } }] },
    limit: 1,
    depth: 0,
  })
  if (existing.docs[0]) return
  await payload.create({
    collection: 'tasks',
    data: {
      project: projectId,
      title: input.title,
      status: input.status,
      priority: input.priority,
      description: docFromPlainText(input.description),
      ...(input.assetId ? { asset: input.assetId } : {}),
      ...(input.versionId ? { version: input.versionId } : {}),
      ...(input.fileIds?.length ? { files: input.fileIds } : {}),
    } as never,
    depth: 0,
  })
}

/**
 * Loads or creates the built-in `Starforge Arena (Demo)` project idempotently.
 */
const demoLocks = new WeakMap<Payload, Promise<LoadDemoProjectResult>>()

export function loadOrCreateDemoProject(payload: Payload, opts?: DemoProjectOptions): Promise<LoadDemoProjectResult> {
  const inflight = demoLocks.get(payload)
  if (inflight) return inflight
  const run = runLoadOrCreateDemoProject(payload, opts).finally(() => {
    if (demoLocks.get(payload) === run) demoLocks.delete(payload)
  })
  demoLocks.set(payload, run)
  return run
}

async function runLoadOrCreateDemoProject(payload: Payload, opts?: DemoProjectOptions): Promise<LoadDemoProjectResult> {
  const { dir: demoDir } = await materializeDemoProject(opts)
  const osKey = currentOs()

  // 1. Find or create project
  const existingProject = (
    await payload.find({
      collection: 'projects',
      where: { name: { equals: DEMO_PROJECT_NAME } },
      limit: 1,
      depth: 0,
    })
  ).docs[0]

  let created = false
  let projectId: number
  if (existingProject) {
    projectId = Number(existingProject.id)
  } else {
    const project = await payload.create({
      collection: 'projects',
      data: { name: DEMO_PROJECT_NAME, description: DEMO_PROJECT_DESCRIPTION },
      depth: 0,
    })
    projectId = Number(project.id)
    created = true
  }

  // 2. Find or create folder source mapped to currentOs() -> demoDir
  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { name: { equals: DEMO_SOURCE_NAME } },
    limit: 20,
    depth: 0,
  })
  const matchingSource = sourcesRes.docs.find((s) => idOf(s.project) === projectId)

  let sourceDoc
  if (matchingSource) {
    const mappings = (matchingSource.mappings ?? {}) as Record<string, string | undefined>
    const needsUpdate = idOf(matchingSource.project) !== projectId || mappings[osKey] !== demoDir
    if (needsUpdate) {
      sourceDoc = await payload.update({
        collection: 'folder-sources',
        id: matchingSource.id,
        data: {
          project: projectId,
          mappings: { ...mappings, [osKey]: demoDir },
        } as never,
        depth: 0,
      })
    } else {
      sourceDoc = matchingSource
    }
  } else {
    sourceDoc = await payload.create({
      collection: 'folder-sources',
      data: {
        name: DEMO_SOURCE_NAME,
        project: projectId,
        mappings: { [osKey]: demoDir },
      } as never,
      depth: 0,
    })
    created = true
  }

  const sourceId = String(sourceDoc.id)

  // 3. Scan immediately and run analysis + reference resolution so metadata & graph edges exist right away.
  const storageSource = toStorageSource(sourceDoc as Parameters<typeof toStorageSource>[0])
  const indexer = createIndexer({ payload, adapter: localAdapter, source: storageSource, watchMode: 'off' })
  await indexer.reconcile()

  const access = createFileAccess({ payload, adapter: localAdapter })
  const cache = sharedCache() ?? noopCache
  try {
    await analyzePending({ payload, access, cache, analyzers: defaultAnalyzers }, { sourceId, concurrency: 2 })
    await relinkUnresolved(payload, { sourceId })
  } finally {
    await access.close().catch(() => undefined)
  }

  // Look up indexed files by relPath
  const filesRes = await payload.find({
    collection: 'files',
    where: { and: [{ sourceId: { equals: sourceId } }, { status: { equals: 'present' } }] },
    limit: 200,
    pagination: false,
    depth: 0,
  })
  const fileByPath = new Map<string, number>()
  for (const f of filesRes.docs) fileByPath.set(String(f.relPath), Number(f.id))

  const idList = (paths: string[]) => paths.map((p) => fileByPath.get(p)).filter((n): n is number => n !== undefined)
  const crateFiles = idList([DEMO_PATHS.crateModel, DEMO_PATHS.crateMaterial, DEMO_PATHS.crateAlbedo, DEMO_PATHS.crateNormal])
  const arenaFiles = idList([DEMO_PATHS.arenaScene, DEMO_PATHS.hudScene, DEMO_PATHS.arenaRulesYaml])
  const crateThumb = fileByPath.get(DEMO_PATHS.crateAlbedo)
  const arenaThumb = fileByPath.get(DEMO_PATHS.heroSheet)

  // 4. Idempotently seed 2 Assets, 2 Versions, 1 Review Playlist, and 3 Tasks
  const crateAssetId = await ensureAsset(payload, projectId, 'Sci-Fi Crate', 'prop', 'review', crateFiles)
  const arenaAssetId = await ensureAsset(payload, projectId, 'Arena 01 Level', 'environment', 'approved', arenaFiles)

  const crateVersion = await ensureFirstVersion(
    payload,
    crateAssetId,
    'Initial crate geometry with metal PBR textures.',
    crateFiles,
    crateThumb,
  )
  const arenaVersion = await ensureFirstVersion(
    payload,
    arenaAssetId,
    'Blockout arena scene linking crate, material, and missing decal placeholder.',
    arenaFiles,
    arenaThumb,
  )

  if (arenaVersion.created) {
    await setReviewStatus(payload, arenaVersion.id, 'approved', {
      note: 'Arena layout approved for vertical slice.',
    })
  } else {
    const existingArenaVer = await payload.findByID({ collection: 'versions', id: arenaVersion.id, depth: 0 }).catch(() => null)
    if (existingArenaVer && existingArenaVer.reviewStatus !== 'approved') {
      await setReviewStatus(payload, arenaVersion.id, 'approved', {
        note: 'Arena layout approved for vertical slice.',
      })
    }
  }

  const playlistsRes = await payload.find({
    collection: 'playlists',
    where: { and: [{ project: { equals: projectId } }, { name: { equals: DEMO_PLAYLIST_NAME } }] },
    limit: 1,
    depth: 0,
  })
  if (!playlistsRes.docs[0]) {
    await createPlaylist(payload, {
      projectId,
      name: DEMO_PLAYLIST_NAME,
      description: 'Sample review queue containing the pending Sci-Fi Crate version.',
      kind: 'manual',
      versionIds: [crateVersion.id],
    })
  }

  const crateMatId = fileByPath.get(DEMO_PATHS.crateMaterial)
  const arenaSceneId = fileByPath.get(DEMO_PATHS.arenaScene)

  await ensureTask(payload, projectId, {
    title: 'Review crate metal material',
    status: 'todo',
    priority: 'medium',
    description: 'Check metallic and roughness response on the crate albedo and normal maps.',
    assetId: crateAssetId,
    versionId: crateVersion.id,
    fileIds: crateMatId ? [crateMatId] : [],
  })
  await ensureTask(payload, projectId, {
    title: 'Fix missing arena decal reference',
    status: 'todo',
    priority: 'high',
    description: `${DEMO_PATHS.arenaScene} references ${DEMO_PATHS.missingDecalRef}, which does not exist in the folder.`,
    assetId: arenaAssetId,
    versionId: arenaVersion.id,
    fileIds: arenaSceneId ? [arenaSceneId] : [],
  })
  await ensureTask(payload, projectId, {
    title: 'Check Arena 01 triangle budget',
    status: 'in-progress',
    priority: 'low',
    description: 'Verify prop counts and lighting placement in Arena 01.',
    assetId: arenaAssetId,
    fileIds: arenaSceneId ? [arenaSceneId] : [],
  })

  return {
    ok: true,
    projectId,
    projectName: DEMO_PROJECT_NAME,
    sourceId,
    created,
    fileCount: filesRes.docs.length,
  }
}
