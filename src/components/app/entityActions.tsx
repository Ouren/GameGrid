'use server'

/**
 * Edit assets and versions (including their custom fields). Plain
 * server actions on the local API: the collections' own hooks validate everything, and their
 * messages come back per field so the form can show them next to the input. A required custom
 * field only blocks a save that sends custom fields (step 4 rule), so edits that do not send them
 * never fail on a field added later.
 */
import { revalidatePath } from 'next/cache'
import { getPayload } from 'payload'
import type { Payload, PayloadRequest, Where } from 'payload'

import config from '@/payload.config'

import { inTransaction } from '@/model/tx'
import { fieldDefsOf } from '@/tasks/sync/hybrid'

import { explain } from './serverHelpers'
import type { FieldErrors } from './serverHelpers'

export type SaveResult = { ok: true; id: number } | { ok: false; error: string; fieldErrors: FieldErrors }

const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'] as const
const ASSET_STATUSES = ['todo', 'in-progress', 'review', 'approved', 'final'] as const

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)
const bad = (error: string, fieldErrors: FieldErrors = {}): SaveResult => ({ ok: false, error, fieldErrors })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export async function updateAsset(id: number, input: { name: string; assetType: string; status: string; customFields?: Record<string, unknown> }): Promise<SaveResult> {
  const aid = asId(id)
  if (aid === null) return bad('That asset does not exist.')
  const name = String(input.name ?? '').trim()
  if (!name) return bad('Give the asset a name.', { name: 'Required.' })
  if (name.length > 120) return bad('Use at most 120 characters for the name.', { name: 'Too long.' })
  try {
    const payload = await getPayload({ config: await config })
    await payload.update({
      collection: 'assets',
      id: aid,
      data: {
        name,
        assetType: (ASSET_TYPES as readonly string[]).includes(input.assetType) ? (input.assetType as (typeof ASSET_TYPES)[number]) : 'other',
        status: (ASSET_STATUSES as readonly string[]).includes(input.status) ? (input.status as (typeof ASSET_STATUSES)[number]) : 'todo',
        ...(isObj(input.customFields) ? { customFields: input.customFields } : {}),
      },
      depth: 0,
    })
    revalidatePath(`/assets/${aid}`)
    revalidatePath('/assets')
    return { ok: true, id: aid }
  } catch (e) {
    const x = explain(e, 'Could not save the asset.')
    return bad(x.error, x.fieldErrors)
  }
}

/** What renaming this asset touches, counted: the tasks that use it, those linked to GitHub, its versions. */
export async function assetRenameFacts(id: number): Promise<{ tasks: number; linked: number; linkedNoField: number; versions: number } | null> {
  const aid = asId(id)
  if (aid === null) return null
  try {
    const payload = await getPayload({ config: await config })
    const [tasks, links, versions] = await Promise.all([
      payload.count({ collection: 'tasks', where: { asset: { equals: aid } } }),
      payload.find({ collection: 'task-links', where: { 'task.asset': { equals: aid } }, limit: 0, pagination: false, depth: 0, select: { connection: true } }),
      payload.count({ collection: 'versions', where: { asset: { equals: aid } } }),
    ])
    // A linked task's Asset goes to GitHub only where the connection has an Asset field of a type GameGrid can send to.
    const connectionOf = (l: { connection?: unknown }) => Number(typeof l.connection === 'object' && l.connection ? (l.connection as { id: number }).id : l.connection)
    const connectionIds = [...new Set(links.docs.map(connectionOf).filter((n) => Number.isInteger(n) && n > 0))]
    const connections = connectionIds.length ? (await payload.find({ collection: 'task-connections', where: { id: { in: connectionIds } }, limit: 0, pagination: false, depth: 0 })).docs : []
    const hasField = new Map(connections.map((c) => [Number(c.id), Boolean(fieldDefsOf(c as unknown as Record<string, unknown>).defs.asset)]))
    let linked = 0
    let linkedNoField = 0
    for (const l of links.docs) {
      if (hasField.get(connectionOf(l))) linked += 1
      else linkedNoField += 1
    }
    return { tasks: tasks.totalDocs, linked, linkedNoField, versions: versions.totalDocs }
  } catch {
    return null
  }
}

export async function updateVersion(id: number, input: { description: string; customFields?: Record<string, unknown> }): Promise<SaveResult> {
  const vid = asId(id)
  if (vid === null) return bad('That version does not exist.')
  try {
    const payload = await getPayload({ config: await config })
    await payload.update({
      collection: 'versions',
      id: vid,
      data: { description: String(input.description ?? '').trim().slice(0, 200) || null, ...(isObj(input.customFields) ? { customFields: input.customFields } : {}) },
      depth: 0,
    })
    revalidatePath(`/versions/${vid}`)
    return { ok: true, id: vid }
  } catch (e) {
    const x = explain(e, 'Could not save the version.')
    return bad(x.error, x.fieldErrors)
  }
}

// ---- Delete --------------------------------------------------------------------------------------------------

/** What a delete removes, counted. The page shows these, and the delete refuses if they are not the same when it runs. */
export interface DeleteFacts {
  versions: number
  reviews: number
  publishes: number
  notes: number
  tags: number
  tasks: number
}
export type DeleteResult = { ok: true; assetId: number | null } | { ok: false; error: string }

export const CHANGED = 'This changed since you looked: check again.'

/** The ids of the notes on these targets, and every reply under them. */
async function noteIdsOn(payload: Payload, req: PayloadRequest | undefined, relationTo: 'assets' | 'versions', ids: number[]): Promise<number[]> {
  if (ids.length === 0) return []
  const found = new Set<number>()
  let level = (await payload.find({ collection: 'notes', where: { and: [{ 'target.relationTo': { equals: relationTo } }, { 'target.value': { in: ids } }] }, limit: 0, pagination: false, depth: 0, select: {}, req })).docs.map((n) => Number(n.id))
  while (level.length) {
    level = level.filter((n) => !found.has(n))
    level.forEach((n) => found.add(n))
    if (level.length === 0) break
    level = (await payload.find({ collection: 'notes', where: { parent: { in: level } }, limit: 0, pagination: false, depth: 0, select: {}, req })).docs.map((n) => Number(n.id))
  }
  return [...found]
}

const tagKeys = (versionIds: number[], asset: number | null) => [...versionIds.map((v) => `versions:${v}`), ...(asset !== null ? [`assets:${asset}`] : [])]

/** Everything that goes with these versions and this asset, counted from the database (inside `req`'s transaction when given). */
async function gather(payload: Payload, req: PayloadRequest | undefined, versionIds: number[], asset: number | null) {
  const some = versionIds.length > 0
  const keys = tagKeys(versionIds, asset)
  const [reviews, publishes, tasks, assetNotes, versionNotes, assignments, overrides] = await Promise.all([
    some ? payload.count({ collection: 'version-reviews', where: { version: { in: versionIds } }, req }) : { totalDocs: 0 },
    some ? payload.count({ collection: 'publishes', where: { version: { in: versionIds } }, req }) : { totalDocs: 0 },
    payload.count({ collection: 'tasks', where: { or: [...(asset !== null ? [{ asset: { equals: asset } }] : []), ...(some ? [{ version: { in: versionIds } }] : [])] }, req }),
    asset !== null ? noteIdsOn(payload, req, 'assets', [asset]) : [],
    noteIdsOn(payload, req, 'versions', versionIds),
    keys.length ? payload.count({ collection: 'tag-assignments', where: { targetKey: { in: keys } }, req }) : { totalDocs: 0 },
    keys.length ? payload.count({ collection: 'tag-overrides', where: { targetKey: { in: keys } }, req }) : { totalDocs: 0 },
  ])
  const noteIds = [...new Set([...assetNotes, ...versionNotes])]
  const facts: DeleteFacts = { versions: versionIds.length, reviews: reviews.totalDocs, publishes: publishes.totalDocs, notes: noteIds.length, tags: assignments.totalDocs + overrides.totalDocs, tasks: tasks.totalDocs }
  return { facts, noteIds, keys }
}

const sameFacts = (a: DeleteFacts, b: DeleteFacts | undefined) => !!b && (Object.keys(a) as (keyof DeleteFacts)[]).every((k) => a[k] === b[k])

/** What deleting this asset or version removes, counted, so the page can say so before asking. */
export async function deleteFacts(kind: 'asset' | 'version', id: number): Promise<DeleteFacts | null> {
  const n = asId(id)
  if (n === null) return null
  try {
    const payload = await getPayload({ config: await config })
    if (kind === 'version') return (await gather(payload, undefined, [n], null)).facts
    const versions = await payload.find({ collection: 'versions', where: { asset: { equals: n } }, limit: 0, pagination: false, depth: 0, select: {} })
    return (await gather(payload, undefined, versions.docs.map((v) => Number(v.id)), n)).facts
  } catch {
    return null
  }
}

/**
 * Removes versions and what hangs on them: their notes, tags, review history and publish records (kept as append-only
 * history while the version lives, gone with it), and the link from tasks, which stay. The files stay: the file records
 * belong to the folders, and nothing here touches a folder. A failed task update fails the whole delete.
 */
async function removeVersions(payload: Payload, req: PayloadRequest, ids: number[], noteIds: number[], keys: string[]) {
  if (noteIds.length) await payload.db.deleteMany({ collection: 'notes', where: { id: { in: noteIds } }, req })
  if (keys.length) for (const collection of ['tag-assignments', 'tag-overrides'] as const) await payload.db.deleteMany({ collection, where: { targetKey: { in: keys } }, req })
  if (ids.length === 0) return
  for (const collection of ['version-reviews', 'publishes'] as const) await payload.db.deleteMany({ collection, where: { version: { in: ids } }, req })
  await unlinkTasks(payload, req, { version: { in: ids } }, 'version')
  await payload.db.deleteMany({ collection: 'versions', where: { id: { in: ids } }, req })
}

async function unlinkTasks(payload: Payload, req: PayloadRequest, where: Where, field: 'asset' | 'version') {
  const done = await payload.update({ collection: 'tasks', where, data: { [field]: null }, depth: 0, req })
  if (done.errors.length) throw new Error('Could not unlink the tasks.')
}

export async function deleteVersion(id: number, seen?: DeleteFacts): Promise<DeleteResult> {
  const vid = asId(id)
  if (vid === null) return { ok: false, error: 'That version does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
    const version = await payload.findByID({ collection: 'versions', id: vid, depth: 0, select: { asset: true } }).catch(() => null)
    if (!version) return { ok: false, error: 'That version does not exist.' }
    const changed = await inTransaction(payload, async (req) => {
      const { facts, noteIds, keys } = await gather(payload, req, [vid], null)
      if (!sameFacts(facts, seen)) return true
      await removeVersions(payload, req, [vid], noteIds, keys)
      return false
    })
    if (changed) return { ok: false, error: CHANGED }
    revalidatePath('/', 'layout')
    return { ok: true, assetId: Number(version.asset) }
  } catch {
    return { ok: false, error: 'Could not delete the version.' }
  }
}

export async function deleteAsset(id: number, seen?: DeleteFacts): Promise<DeleteResult> {
  const aid = asId(id)
  if (aid === null) return { ok: false, error: 'That asset does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
    const asset = await payload.findByID({ collection: 'assets', id: aid, depth: 0, select: {} }).catch(() => null)
    if (!asset) return { ok: false, error: 'That asset does not exist.' }
    const changed = await inTransaction(payload, async (req) => {
      const versions = await payload.find({ collection: 'versions', where: { asset: { equals: aid } }, limit: 0, pagination: false, depth: 0, select: {}, req })
      const ids = versions.docs.map((v) => Number(v.id))
      const { facts, noteIds, keys } = await gather(payload, req, ids, aid)
      if (!sameFacts(facts, seen)) return true
      await removeVersions(payload, req, ids, noteIds, keys)
      await unlinkTasks(payload, req, { asset: { equals: aid } }, 'asset')
      await payload.db.deleteMany({ collection: 'assets', where: { id: { equals: aid } }, req })
      return false
    })
    if (changed) return { ok: false, error: CHANGED }
    revalidatePath('/', 'layout')
    return { ok: true, assetId: null }
  } catch {
    return { ok: false, error: 'Could not delete the asset.' }
  }
}

/** Takes one file out of an asset. The file record and the file on disk are not touched. */
export async function removeFileFromAsset(assetId: number, fileId: number): Promise<DeleteResult> {
  const aid = asId(assetId)
  const fid = asId(fileId)
  if (aid === null || fid === null) return { ok: false, error: 'That file is not part of this asset.' }
  try {
    const payload = await getPayload({ config: await config })
    const asset = await payload.findByID({ collection: 'assets', id: aid, depth: 0, select: { files: true } })
    const have = ((asset.files ?? []) as unknown[]).map((f) => Number(typeof f === 'object' && f ? (f as { id: number }).id : f))
    if (!have.includes(fid)) return { ok: false, error: 'That file is not part of this asset.' }
    await payload.update({ collection: 'assets', id: aid, data: { files: have.filter((n) => n !== fid) }, depth: 0 })
    revalidatePath(`/assets/${aid}`)
    return { ok: true, assetId: aid }
  } catch {
    return { ok: false, error: 'Could not remove the file.' }
  }
}
