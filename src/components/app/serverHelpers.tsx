/**
 * Small helpers shared by the server actions (no 'use server' here on purpose: everything exported
 * from a 'use server' file becomes a public action, and these are plain functions).
 */
import type { Payload } from 'payload'

/** The first project, or a new "My project" so tasks and assets always have somewhere to live. */
export async function ensureProject(payload: Payload): Promise<number> {
  const first = (await payload.find({ collection: 'projects', limit: 1, sort: 'id', depth: 0 })).docs[0]
  if (first) return Number(first.id)
  return Number((await payload.create({ collection: 'projects', data: { name: 'My project' }, depth: 0 })).id)
}

/**
 * The project this profile is working in: the one saved in its preferences if it still exists, else the
 * first project, else a new "My project". Tasks, assets and versions all use it.
 */
export async function currentProjectId(payload: Payload): Promise<number> {
  try {
    const { cookies } = await import('next/headers')
    const { getCurrentProfile, PROFILE_COOKIE } = await import('@/profiles')
    const { parsePrefs } = await import('@/prefs/schema')
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    const id = parsePrefs(profile.preferences).currentProject
    if (id) {
      const found = await payload.findByID({ collection: 'projects', id, depth: 0, select: { name: true } }).catch(() => null)
      if (found) return Number(found.id)
    }
  } catch {
    // fall through to the first project
  }
  return ensureProject(payload)
}

/** The current project's id and name, for pages that work on one project. */
export async function currentProject(): Promise<{ id: number; name: string }> {
  const { getAppPayload } = await import('@/lib/getAppPayload')
  const payload = await getAppPayload()
  const id = await currentProjectId(payload)
  const doc = await payload.findByID({ collection: 'projects', id, depth: 0, select: { name: true } }).catch(() => null)
  return { id, name: String(doc?.name ?? 'My project') }
}

/** Whether any folder belongs to the project: without one, naming and audits have nothing to look at. */
export async function projectHasFolders(payload: Payload, projectId: number): Promise<boolean> {
  return (await payload.count({ collection: 'folder-sources', where: { project: { equals: projectId } } })).totalDocs > 0
}

export type FieldErrors = Record<string, string>
export interface Explained {
  error: string
  /** Messages by custom field key (or by form field name for other fields). */
  fieldErrors: FieldErrors
}

/**
 * Turns whatever a failed save threw into text for the form: custom field problems by key
 * (CustomFieldsError `.issues`, or Payload's ValidationError `.data.errors` with paths like
 * `customFields.<key>`), other field problems by field name, else one general sentence.
 */
export function explain(e: unknown, fallback: string): Explained {
  const fieldErrors: FieldErrors = {}
  const add = (path: unknown, message: unknown) => {
    const key = String(path ?? '').replace(/^customFields\.?/, '') || 'customFields'
    if (message) fieldErrors[key] = fieldErrors[key] ?? String(message)
  }
  const err = e as { issues?: { path?: string; message?: string }[]; data?: { errors?: { path?: string; message?: string }[] } } | null
  if (Array.isArray(err?.issues)) for (const i of err.issues) add(i.path, i.message)
  else if (Array.isArray(err?.data?.errors)) for (const i of err.data.errors) add(i.path, i.message)
  const first = Object.values(fieldErrors)[0]
  // A problem that has no input to sit under (several unknown keys, or custom fields that are not an object) is shown as the main message.
  const orphan = Object.entries(fieldErrors).find(([k]) => !/^[a-z][a-z0-9_]{0,39}$/.test(k) || k === 'customFields')
  return { error: orphan ? orphan[1] : first ? 'Please fix the highlighted fields.' : fallback, fieldErrors }
}

import { loadDefinitions } from '@/model'
import type { CustomFieldEntity } from '@/model'

import type { FieldDef } from './CustomFieldsForm'
import type { LinkOption, TaskRow } from './TaskList'

/** The custom field definitions of one entity, in display order, as plain data for a form. */
export async function fieldDefsFor(payload: Payload, entity: CustomFieldEntity): Promise<FieldDef[]> {
  const defs = await loadDefinitions(payload, entity)
  return defs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options ?? null, required: d.required ?? false }))
}

const idOf = (v: unknown): number | null => (v === null || v === undefined ? null : Number(typeof v === 'object' ? (v as { id: number }).id : v))

async function linkedProject(payload: Payload, assetId?: number, versionId?: number, fileId?: number): Promise<number | null> {
  if (fileId) {
    const source = (await payload.findByID({ collection: 'files', id: fileId, depth: 0 }).catch(() => null))?.sourceId
    return source ? idOf((await payload.findByID({ collection: 'folder-sources', id: Number(source), depth: 0 }).catch(() => null))?.project) : null
  }
  let asset = assetId ?? null
  if (!asset && versionId) asset = idOf((await payload.findByID({ collection: 'versions', id: versionId, depth: 0 }).catch(() => null))?.asset)
  if (!asset) return null
  return idOf((await payload.findByID({ collection: 'assets', id: asset, depth: 0 }).catch(() => null))?.project)
}

/** Everything a TaskList needs: the tasks (optionally for one asset or version), and the choices for links. */
export async function loadTaskData(payload: Payload, where: { status?: string; assetId?: number; versionId?: number; fileId?: number } = {}): Promise<{ projectId: number; tasks: TaskRow[]; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[] }> {
  const and: Parameters<Payload['find']>[0]['where'][] = []
  const w: { and: Record<string, unknown>[] } = { and: [] }
  if (where.status) w.and.push({ status: { equals: where.status } })
  // As the task filter's "linked asset" does: the asset's own tasks and those of its versions.
  if (where.assetId) w.and.push({ or: [{ asset: { equals: where.assetId } }, { 'version.asset': { equals: where.assetId } }] })
  if (where.versionId) w.and.push({ version: { equals: where.versionId } })
  if (where.fileId) w.and.push({ files: { in: [where.fileId] } })
  // The task list and the link choices belong to the current project; one asset's or version's panel shows all of its own tasks.
  const project = await currentProjectId(payload)
  if (!where.assetId && !where.versionId && !where.fileId) w.and.push({ or: [{ project: { equals: project } }, { 'asset.project': { equals: project } }, { 'version.asset.project': { equals: project } }] })
  void and
  // A task created from an asset's or version's panel belongs to that asset's project.
  const projectId = (await linkedProject(payload, where.assetId, where.versionId, where.fileId)) ?? project
  const [tasks, assets, versions, defs] = await Promise.all([
    payload.find({ collection: 'tasks', where: w.and.length ? (w as never) : undefined, sort: '-id', limit: 500, depth: 0 }),
    payload.find({ collection: 'assets', where: { project: { equals: project } }, sort: 'name', limit: 500, depth: 0, select: { name: true } }),
    payload.find({ collection: 'versions', where: { 'asset.project': { equals: project } }, sort: '-id', limit: 500, depth: 1, select: { number: true, asset: true } }),
    fieldDefsFor(payload, 'tasks'),
  ])
  return {
    projectId,
    tasks: tasks.docs.map((t) => ({
      id: Number(t.id),
      title: t.title,
      owner: t.owner ?? '',
      status: t.status,
      assetId: idOf(t.asset),
      versionId: idOf(t.version),
      customFields: t.customFields && typeof t.customFields === 'object' && !Array.isArray(t.customFields) ? (t.customFields as Record<string, unknown>) : {},
    })),
    assets: assets.docs.map((a) => ({ id: Number(a.id), label: String(a.name) })),
    versions: versions.docs.map((v) => ({ id: Number(v.id), label: `${typeof v.asset === 'object' && v.asset ? v.asset.name : 'Asset'} v${v.number}` })),
    defs,
  }
}

import { cookies } from 'next/headers'

import { parseNoteAnnotation } from '@/model/noteAnnotation'
import { PROFILE_COOKIE, getCurrentProfile } from '@/profiles'
import type { NoteView } from './NoteThread'

/** The current profile's id (from the profile cookie), or null if it cannot be told. */
export async function currentProfileId(payload: Payload): Promise<number | null> {
  try {
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    return Number(profile.id)
  } catch {
    return null
  }
}

/** Every note on an asset, a version or a task, replies included (a reply carries its thread's target), oldest first. */
export async function loadNotes(payload: Payload, targetType: 'assets' | 'versions' | 'tasks', targetId: number): Promise<{ notes: NoteView[]; me: number | null }> {
  const [found, me] = await Promise.all([
    payload.find({
      collection: 'notes',
      where: { target: { equals: { relationTo: targetType, value: targetId } } },
      sort: 'id',
      limit: 1000,
      pagination: false,
      depth: 1,
    }),
    currentProfileId(payload),
  ])
  return {
    me,
    notes: found.docs.map((n) => {
      const p = n.profile && typeof n.profile === 'object' ? n.profile : null
      const parent = n.parent && typeof n.parent === 'object' ? n.parent.id : n.parent
      return {
        id: Number(n.id),
        parentId: parent ? Number(parent) : null,
        body: n.deleted ? null : (n.body as Record<string, unknown>),
        annotation: n.deleted ? null : parseNoteAnnotation((n as { annotation?: unknown }).annotation),
        deleted: Boolean(n.deleted),
        authorId: p ? Number(p.id) : null,
        authorName: p ? p.name : 'Unknown',
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      }
    }),
  }
}

/** The current profile's preferences for a server page (the defaults if they cannot be read). */
export async function currentPrefs(payload: Payload): Promise<Prefs> {
  try {
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    return parsePrefs(profile.preferences)
  } catch {
    return parsePrefs({})
  }
}

import { parsePrefs } from '@/prefs/schema'
import type { Prefs } from '@/prefs/schema'
import { COLLECTIONS, reposOf } from '@/tasks/sync/engine'
import { resolveDefaultCreateTarget } from '@/tasks/sync/writes'
import type { CreateTargetOption, ProjectTrackerInfo } from './tasksView'

/** Loads a project's tracker connection state and default online create target for Tasks pages. */
export async function loadProjectTrackerInfo(payload: Payload, projectId: number): Promise<ProjectTrackerInfo> {
  try {
    const [connsRes, createTarget] = await Promise.all([
      payload.find({
        collection: COLLECTIONS.connections as never,
        where: { project: { equals: projectId } } as never,
        limit: 20,
        depth: 0,
        overrideAccess: true,
      } as never),
      resolveDefaultCreateTarget(payload, projectId),
    ])
    const conns = connsRes.docs as unknown as (Record<string, unknown> & { id: number })[]
    const availableTargets: CreateTargetOption[] = []
    for (const c of conns) {
      if (c.mode !== 'two-way') continue
      const kind = typeof c.provider === 'string' && c.provider ? c.provider : 'github'
      for (const r of reposOf(c)) {
        if (!r.noGrant) availableTargets.push({ connectionId: Number(c.id), kind, repo: r.fullName })
      }
    }
    return {
      hasConnection: conns.length > 0,
      createTarget,
      availableTargets,
    }
  } catch {
    return { hasConnection: false, createTarget: null, availableTargets: [] }
  }
}
