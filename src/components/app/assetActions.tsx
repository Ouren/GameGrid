'use server'

/**
 * Create assets and versions from files, and change which files a version holds. Plain server
 * actions on the local API; the collections' own hooks assign version numbers and validate fields.
 * Code files can never be added (they are not tracked as content).
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import {
  addFilesToVersion as lifecycleAddFiles,
  ASSET_TYPES,
  createAssetWithV1,
  recordNextVersion,
  removeFileFromVersion as lifecycleRemoveFile,
  type AssetType,
} from '@/model/entityLifecycle'
import { SIDECAR_KINDS, traverseReferences } from '@/model/references'
import { getActiveSchema } from '@/naming/active'
import { suggestAsset } from '@/naming/assetFromFiles'
import { emptySchema } from '@/naming/schema'

import { getRequestProjectId } from '@/runtime/workspaceContext'

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }

const MAX_FILES = 500

type P = Awaited<ReturnType<typeof getAppPayload>>

const asIds = (v: unknown): number[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))].slice(0, MAX_FILES) : []

/** Only real, non-code file records can go into a version. */
async function usableFileIds(payload: P, ids: number[]): Promise<number[]> {
  if (!ids.length) return []
  const found = await payload.find({ collection: 'files', where: { and: [{ id: { in: ids } }, { class: { not_equals: 'code' } }] }, limit: 0, pagination: false, depth: 0, select: { name: true } })
  const ok = new Set(found.docs.map((d) => Number(d.id)))
  return ids.filter((i) => ok.has(i))
}


export async function listAssets(): Promise<{ id: number; name: string }[]> {
  const payload = await getAppPayload()
  const res = await payload.find({ collection: 'assets', where: { project: { equals: await getRequestProjectId(payload) } }, sort: 'name', limit: 500, depth: 0, select: { name: true } })
  return res.docs.map((a) => ({ id: Number(a.id), name: String(a.name) }))
}

/**
 * The name and type the Create asset form fills in for these files: their names, folders and classes in the index,
 * and the project's naming schema. No file is opened or read.
 */
export async function suggestAssetFromFiles(fileIds: number[]): Promise<{ name: string; type: string; bySchema: boolean }> {
  const none = { name: '', type: 'other', bySchema: false }
  try {
    const payload = await getAppPayload()
    const ids = asIds(fileIds)
    if (!ids.length) return none
    const found = await payload.find({ collection: 'files', where: { and: [{ id: { in: ids } }, { class: { not_equals: 'code' } }] }, limit: 0, pagination: false, depth: 0, select: { name: true, relPath: true, class: true } })
    const facts = found.docs
      .sort((x, y) => ids.indexOf(Number(x.id)) - ids.indexOf(Number(y.id)))
      .map((d) => ({ name: String(d.name), relPath: String(d.relPath), class: String(d.class) }))
    let schema = emptySchema()
    try {
      schema = (await getActiveSchema(payload, await getRequestProjectId(payload))).active
    } catch {
      // No usable schema: the files' own names are used.
    }
    return suggestAsset(facts, schema)
  } catch {
    return none
  }
}

/** A new asset holding these files, with its first version. */
export async function createAssetFromFiles(name: string, assetType: string, fileIds: number[]): Promise<Result<{ assetId: number; versionId: number }>> {
  const n = String(name ?? '').trim()
  if (!n) return { ok: false, error: 'Give the asset a name.' }
  if (n.length > 120) return { ok: false, error: 'Use at most 120 characters for the name.' }
  const type: AssetType = (ASSET_TYPES as readonly string[]).includes(assetType) ? (assetType as AssetType) : 'other'
  try {
    const payload = await getAppPayload()
    const ids = await usableFileIds(payload, asIds(fileIds))
    if (!ids.length) return { ok: false, error: 'Select at least one file that is not a code file.' }
    const projectId = await getRequestProjectId(payload)
    const created = await createAssetWithV1(payload, { projectId, name: n, assetType: type, fileIds: ids })
    revalidatePath('/versions')
    revalidatePath('/files')
    revalidatePath('/assets')
    return { ok: true, assetId: created.assetId, versionId: created.versionId }
  } catch {
    return { ok: false, error: 'Could not create the asset.' }
  }
}

/** A new version of an existing asset. The number is assigned by the collection. */
export async function addVersionToAsset(assetId: number, fileIds: number[], description: string): Promise<Result<{ versionId: number }>> {
  try {
    const payload = await getAppPayload()
    const ids = await usableFileIds(payload, asIds(fileIds))
    if (!ids.length) return { ok: false, error: 'Select at least one file that is not a code file.' }
    const res = await recordNextVersion(payload, { assetId: Number(assetId), fileIds: ids, description })
    if (!res.ok) return res
    revalidatePath(`/assets/${Number(assetId)}`)
    revalidatePath('/versions')
    revalidatePath('/files')
    return { ok: true, versionId: res.versionId }
  } catch {
    return { ok: false, error: 'Could not create the version.' }
  }
}

export async function addFilesToVersion(versionId: number, fileIds: number[]): Promise<Result> {
  try {
    const payload = await getAppPayload()
    const add = await usableFileIds(payload, asIds(fileIds))
    if (!add.length) return { ok: false, error: 'Pick a file that is not a code file.' }
    const res = await lifecycleAddFiles(payload, Number(versionId), add, MAX_FILES)
    if (!res.ok) return res
    revalidatePath(`/versions/${Number(versionId)}`)
    revalidatePath('/files')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not add the file.' }
  }
}

export async function removeFileFromVersion(versionId: number, fileId: number): Promise<Result> {
  try {
    const payload = await getAppPayload()
    const res = await lifecycleRemoveFile(payload, Number(versionId), Number(fileId))
    if (!res.ok) return res
    revalidatePath(`/versions/${Number(versionId)}`)
    revalidatePath('/files')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not remove the file.' }
  }
}

/** Reference kinds included when packing referenced textures, materials, shaders, or buffers into an asset or version. */
const DEPENDENCY_PACK_KINDS = [
  'material-lib',
  'material',
  'texture',
  'buffer',
  'shader',
  'external-resource',
  'sprite-frame',
  'sprite-layer-frame',
  'font-atlas',
  'sound-file',
  'sprite',
  'tileset',
  'package-import',
  'soft-package',
  'prefab',
  'mesh',
  'audio',
  'animation',
  'uses',
] as const

/** Transitive present non-code referenced dependencies (textures, materials, shaders, buffers) not already in `fileIds`. */
export async function referencedDependenciesForFiles(
  fileIds: number[],
): Promise<{ ids: number[]; names: string[]; truncated: boolean }> {
  try {
    const base = asIds(fileIds)
    if (!base.length) return { ids: [], names: [], truncated: false }
    const payload = await getAppPayload()
    const baseSet = new Set(base.map(String))
    const graph = await traverseReferences(payload, base.map(String), {
      maxDepth: 3,
      maxNodes: 200,
      kinds: DEPENDENCY_PACK_KINDS,
      excludeKinds: SIDECAR_KINDS,
    })
    const candidateIds = graph.nodeIds
      .filter((id) => !baseSet.has(id) && /^\d+$/.test(id))
      .map(Number)
    if (!candidateIds.length) return { ids: [], names: [], truncated: graph.truncated }
    const found = await payload.find({
      collection: 'files',
      where: {
        and: [
          { id: { in: candidateIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
        ],
      },
      limit: 0,
      pagination: false,
      depth: 0,
      select: { name: true },
    })
    return {
      ids: found.docs.map((d) => Number(d.id)),
      names: found.docs.map((d) => String(d.name)),
      truncated: graph.truncated,
    }
  } catch {
    return { ids: [], names: [], truncated: false }
  }
}

/** Name search for the "add files" box on the version page (non-code, present files only). */
export async function searchFilesToAdd(q: string): Promise<{ id: number; name: string; relPath: string }[]> {
  const text = String(q ?? '').trim()
  if (!text) return []
  const payload = await getAppPayload()
  const res = await payload.find({
    collection: 'files',
    where: { and: [{ class: { not_equals: 'code' } }, { status: { equals: 'present' } }, { name: { contains: text } }] },
    sort: 'name',
    limit: 20,
    depth: 0,
    select: { name: true, relPath: true },
  })
  return res.docs.map((f) => ({ id: Number(f.id), name: String(f.name), relPath: String(f.relPath) }))
}
