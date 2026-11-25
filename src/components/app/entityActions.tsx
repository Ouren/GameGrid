'use server'

/**
 * Create, edit and delete tasks; edit assets and versions (including their custom fields). Plain
 * server actions on the local API: the collections' own hooks validate everything, and their
 * messages come back per field so the form can show them next to the input. A required custom
 * field only blocks a save that sends custom fields (step 4 rule), so edits that do not send them
 * never fail on a field added later.
 */
import { revalidatePath } from 'next/cache'
import { getPayload } from 'payload'

import config from '@/payload.config'

import { currentProjectId, explain } from './serverHelpers'
import type { FieldErrors } from './serverHelpers'

export type SaveResult = { ok: true; id: number } | { ok: false; error: string; fieldErrors: FieldErrors }

const TASK_STATUSES = ['todo', 'in-progress', 'blocked', 'done'] as const
const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'] as const
const ASSET_STATUSES = ['todo', 'in-progress', 'review', 'approved', 'final'] as const

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)
const bad = (error: string, fieldErrors: FieldErrors = {}): SaveResult => ({ ok: false, error, fieldErrors })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export interface TaskInput {
  title: string
  owner: string
  status: string
  assetId: number | null
  versionId: number | null
  /** Only sent when the form shows custom fields. */
  customFields?: Record<string, unknown>
}

function checkTask(input: TaskInput): { ok: true; title: string; owner: string; status: (typeof TASK_STATUSES)[number] } | { ok: false; result: SaveResult } {
  const title = String(input.title ?? '').trim()
  if (!title) return { ok: false, result: bad('Give the task a title.', { title: 'Required.' }) }
  if (title.length > 200) return { ok: false, result: bad('Use at most 200 characters for the title.', { title: 'Too long.' }) }
  const owner = String(input.owner ?? '').trim().slice(0, 100)
  const status = (TASK_STATUSES as readonly string[]).includes(input.status) ? (input.status as (typeof TASK_STATUSES)[number]) : 'todo'
  return { ok: true, title, owner, status }
}

/** A task about an asset or version belongs to that asset's project; a loose task belongs to the current one. */
async function projectFor(payload: Awaited<ReturnType<typeof getPayload>>, assetId: number | null, versionId: number | null): Promise<number> {
  const idOf = (v: unknown) => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)
  if (assetId) {
    const a = await payload.findByID({ collection: 'assets', id: assetId, depth: 0, select: { project: true } }).catch(() => null)
    if (a?.project) return idOf(a.project)
  }
  if (versionId) {
    const v = await payload.findByID({ collection: 'versions', id: versionId, depth: 1, select: { asset: true } }).catch(() => null)
    const asset = v?.asset && typeof v.asset === 'object' ? v.asset : null
    if (asset?.project) return idOf(asset.project)
  }
  return currentProjectId(payload)
}

export async function createTask(input: TaskInput): Promise<SaveResult> {
  const c = checkTask(input)
  if (!c.ok) return c.result
  try {
    const payload = await getPayload({ config: await config })
    const task = await payload.create({
      collection: 'tasks',
      data: {
        project: await projectFor(payload, asId(input.assetId), asId(input.versionId)),
        title: c.title,
        owner: c.owner || undefined,
        status: c.status,
        asset: asId(input.assetId) ?? undefined,
        version: asId(input.versionId) ?? undefined,
        customFields: isObj(input.customFields) ? input.customFields : undefined,
      },
      depth: 0,
    })
    revalidatePath('/tasks')
    return { ok: true, id: Number(task.id) }
  } catch (e) {
    const x = explain(e, 'Could not create the task.')
    return bad(x.error, x.fieldErrors)
  }
}

export async function updateTask(id: number, input: TaskInput): Promise<SaveResult> {
  const tid = asId(id)
  if (tid === null) return bad('That task does not exist.')
  const c = checkTask(input)
  if (!c.ok) return c.result
  try {
    const payload = await getPayload({ config: await config })
    await payload.update({
      collection: 'tasks',
      id: tid,
      data: {
        project: await projectFor(payload, asId(input.assetId), asId(input.versionId)),
        title: c.title,
        owner: c.owner || null,
        status: c.status,
        asset: asId(input.assetId),
        version: asId(input.versionId),
        ...(isObj(input.customFields) ? { customFields: input.customFields } : {}),
      },
      depth: 0,
    })
    revalidatePath('/tasks')
    return { ok: true, id: tid }
  } catch (e) {
    const x = explain(e, 'Could not save the task.')
    return bad(x.error, x.fieldErrors)
  }
}

export async function deleteTask(id: number): Promise<{ ok: boolean; error?: string }> {
  const tid = asId(id)
  if (tid === null) return { ok: false, error: 'That task does not exist.' }
  try {
    const payload = await getPayload({ config: await config })
    await payload.delete({ collection: 'tasks', id: tid })
    revalidatePath('/tasks')
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not delete the task.' }
  }
}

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
