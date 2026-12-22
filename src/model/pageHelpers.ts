/**
 * Small helpers shared by server pages and actions (no 'use server' here on purpose: everything exported
 * from a 'use server' file becomes a public action, and these are plain functions).
 * Request-scoped profile, preference, project, and folder-presence lookups live in `@/runtime/workspaceContext`.
 */
import type { Payload } from 'payload'

import type { FieldDef } from '@/components/app/CustomFieldsForm'
import type { NoteView } from '@/components/app/NoteThread'
import type { LinkOption, TaskRow } from '@/components/app/TaskList'
import type { CreateTargetOption, ProjectTrackerInfo } from '@/components/app/tasksView'
import { explain, type Explained, type FieldErrors } from '@/lib/formErrors'
import { loadDefinitions, type CustomFieldEntity } from '@/model'
import { parseNoteAnnotation } from '@/model/noteAnnotation'
import { idOf } from '@/model/relationIds'
import { getRequestProfileId, getRequestProjectId } from '@/runtime/workspaceContext'
import { COLLECTIONS, reposOf } from '@/tasks/sync/engine'
import { resolveDefaultCreateTarget } from '@/tasks/sync/writes'

export { explain, type Explained, type FieldErrors }

/** The custom field definitions of one entity, in display order, as plain data for a form. */
export async function fieldDefsFor(payload: Payload, entity: CustomFieldEntity): Promise<FieldDef[]> {
  const defs = await loadDefinitions(payload, entity)
  return defs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options ?? null, required: d.required ?? false }))
}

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
  const w: { and: Record<string, unknown>[] } = { and: [] }
  if (where.status) w.and.push({ status: { equals: where.status } })
  // As the task filter's "linked asset" does: the asset's own tasks and those of its versions.
  if (where.assetId) w.and.push({ or: [{ asset: { equals: where.assetId } }, { 'version.asset': { equals: where.assetId } }] })
  if (where.versionId) w.and.push({ version: { equals: where.versionId } })
  if (where.fileId) w.and.push({ files: { in: [where.fileId] } })
  // The task list and the link choices belong to the current project; one asset's or version's panel shows all of its own tasks.
  const project = await getRequestProjectId(payload)
  if (!where.assetId && !where.versionId && !where.fileId) w.and.push({ or: [{ project: { equals: project } }, { 'asset.project': { equals: project } }, { 'version.asset.project': { equals: project } }] })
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
    getRequestProfileId(payload),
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
