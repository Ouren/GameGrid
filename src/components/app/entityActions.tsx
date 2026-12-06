'use server'

/**
 * Edit assets and versions (including their custom fields). Plain
 * server actions on the local API: the collections' own hooks validate everything, and their
 * messages come back per field so the form can show them next to the input. A required custom
 * field only blocks a save that sends custom fields (step 4 rule), so edits that do not send them
 * never fail on a field added later.
 */
import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import {
  deleteAsset as lifecycleDeleteAsset,
  deleteFacts as lifecycleDeleteFacts,
  deleteVersion as lifecycleDeleteVersion,
  type DeleteFacts,
  type EntityDeleteResult,
} from '@/model/entityLifecycle'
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
    const payload = await getAppPayload()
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
    const payload = await getAppPayload()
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
    const payload = await getAppPayload()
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

/** What deleting this asset or version removes, counted, so the page can say so before asking. */
export type { DeleteFacts }
export type DeleteResult = EntityDeleteResult

export async function deleteFacts(kind: 'asset' | 'version', id: number): Promise<DeleteFacts | null> {
  const n = asId(id)
  if (n === null) return null
  try {
    const payload = await getAppPayload()
    return await lifecycleDeleteFacts(payload, kind, n)
  } catch {
    return null
  }
}

export async function deleteVersion(id: number, seen?: DeleteFacts): Promise<DeleteResult> {
  const vid = asId(id)
  if (vid === null) return { ok: false, error: 'That version does not exist.' }
  try {
    const payload = await getAppPayload()
    const res = await lifecycleDeleteVersion(payload, vid, seen)
    if (res.ok) revalidatePath('/', 'layout')
    return res
  } catch {
    return { ok: false, error: 'Could not delete the version.' }
  }
}

export async function deleteAsset(id: number, seen?: DeleteFacts): Promise<DeleteResult> {
  const aid = asId(id)
  if (aid === null) return { ok: false, error: 'That asset does not exist.' }
  try {
    const payload = await getAppPayload()
    const res = await lifecycleDeleteAsset(payload, aid, seen)
    if (res.ok) revalidatePath('/', 'layout')
    return res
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
    const payload = await getAppPayload()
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
