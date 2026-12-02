/** Server only: one task with everything its page shows, and the choices its form offers. */
import type { Payload } from 'payload'

import type { FieldDef } from './CustomFieldsForm'
import { fieldDefsFor } from './serverHelpers'
import type { ChangeEntry, TaskDetailData, TaskOptions } from './taskDetailView'

const idOf = (v: unknown): number | null => (v === null || v === undefined ? null : Number(typeof v === 'object' ? (v as { id: number }).id : v))
const idsOf = (v: unknown): number[] => (Array.isArray(v) ? v.flatMap((x) => idOf(x) ?? []) : [])

const all = { limit: 0, pagination: false as const, depth: 0 }
const versionName = (v: { asset?: unknown; number?: unknown }) => `${v.asset && typeof v.asset === 'object' ? (v.asset as { name?: string }).name : 'Asset'} v${v.number}`

export async function loadTaskOptions(payload: Payload, projectId: number): Promise<TaskOptions> {
  const [profiles, labels, milestones, assets, versions, projects] = await Promise.all([
    payload.find({ collection: 'profiles', sort: 'name', ...all, select: { name: true, deletedAt: true } }),
    payload.find({ collection: 'task-labels', where: { project: { equals: projectId } }, sort: 'name', ...all }),
    payload.find({ collection: 'milestones', where: { project: { equals: projectId } }, sort: 'title', ...all }),
    payload.find({ collection: 'assets', where: { project: { equals: projectId } }, sort: 'name', limit: 500, depth: 0, select: { name: true } }),
    payload.find({ collection: 'versions', where: { 'asset.project': { equals: projectId } }, sort: '-id', limit: 500, depth: 1, select: { number: true, asset: true } }),
    payload.find({ collection: 'projects', sort: 'name', ...all, select: { name: true } }),
  ])
  return {
    profiles: profiles.docs.filter((p) => !p.deletedAt).map((p) => ({ id: Number(p.id), name: String(p.name) })),
    formerProfiles: profiles.docs.filter((p) => p.deletedAt).map((p) => ({ id: Number(p.id), name: String(p.name) })),
    labels: labels.docs.map((l) => ({ id: Number(l.id), name: String(l.name), color: String(l.color) })),
    milestones: milestones.docs.map((m) => ({ id: Number(m.id), name: String(m.title) })),
    assets: assets.docs.map((a) => ({ id: Number(a.id), name: String(a.name) })),
    versions: versions.docs.map((v) => ({ id: Number(v.id), name: versionName(v) })),
    projects: projects.docs.map((p) => ({ id: Number(p.id), name: String(p.name) })),
  }
}

const LOG_SHOWN = 200

export async function loadTaskDetail(payload: Payload, id: number): Promise<{ task: TaskDetailData; options: TaskOptions; defs: FieldDef[]; log: ChangeEntry[]; logTotal: number } | null> {
  const t = await payload.findByID({ collection: 'tasks', id, depth: 0 }).catch(() => null)
  if (!t) return null
  const projectId = idOf(t.project)!
  const fileIds = idsOf(t.files)
  // The log is kept by ref, not id: an id can come back after a delete, a ref cannot.
  const ref = Number(t.ref)
  const [options, defs, events, files] = await Promise.all([
    loadTaskOptions(payload, projectId),
    fieldDefsFor(payload, 'tasks'),
    payload.find({ collection: 'task-events', where: { task: { equals: ref } }, sort: '-id', limit: LOG_SHOWN, depth: 0 }),
    fileIds.length ? payload.find({ collection: 'files', where: { id: { in: fileIds } }, ...all, select: { name: true, relPath: true } }) : Promise.resolve({ docs: [] }),
  ])
  // The linked asset and version may be older than the 500 the pickers offer.
  const assetId = idOf(t.asset)
  const versionId = idOf(t.version)
  if (assetId && !options.assets.some((a) => a.id === assetId)) {
    const a = await payload.findByID({ collection: 'assets', id: assetId, depth: 0 }).catch(() => null)
    if (a) options.assets.push({ id: assetId, name: String(a.name) })
  }
  if (versionId && !options.versions.some((v) => v.id === versionId)) {
    const v = await payload.findByID({ collection: 'versions', id: versionId, depth: 1 }).catch(() => null)
    if (v) options.versions.push({ id: versionId, name: versionName(v) })
  }
  // The change log names deleted profiles too.
  const names = new Map([...options.profiles, ...(options.formerProfiles ?? [])].map((p) => [p.id, p.name]))
  return {
    options,
    defs,
    logTotal: events.totalDocs,
    log: events.docs.map((e) => ({ id: Number(e.id), at: String(e.at), who: names.get(idOf(e.profile) ?? -1) ?? null, field: String(e.field), from: e.from ?? null, to: e.to ?? null, source: (e as { source?: unknown }).source === 'github' ? 'github' : 'local' })),
    task: {
      id,
      ref,
      projectId,
      title: t.title,
      description: (t.description as Record<string, unknown> | null | undefined) ?? null,
      status: t.status,
      priority: t.priority ?? 'none',
      dueDate: t.dueDate ?? '',
      startDate: (t as { startDate?: string | null }).startDate ?? '',
      effort: (t as { effort?: string | null }).effort ?? '',
      owner: t.owner ?? '',
      assignees: idsOf(t.assignees),
      labels: idsOf(t.labels),
      milestoneId: idOf(t.milestone),
      assetId,
      versionId,
      files: files.docs.map((f) => ({ id: Number(f.id), name: String(f.name), relPath: String(f.relPath) })),
      customFields: t.customFields && typeof t.customFields === 'object' && !Array.isArray(t.customFields) ? (t.customFields as Record<string, unknown>) : {},
      updatedAt: t.updatedAt,
    },
  }
}
