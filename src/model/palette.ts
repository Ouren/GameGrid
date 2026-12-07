/**
 * Project-scoped search index queries for the Ctrl+K Command Palette (`@mantine/spotlight`).
 */
import type { Payload } from 'payload'

import { buildVersionsWhere } from './versionQuery'

export type PaletteGroup = 'Navigate' | 'Assets' | 'Versions' | 'Tasks' | 'Review queues' | 'Milestones'

export interface PaletteHit {
  id: string
  group: PaletteGroup
  label: string
  description?: string
  href: string
  keywords?: string[]
}

export const STATIC_PALETTE_ROUTES: readonly PaletteHit[] = [
  { id: 'nav-overview', group: 'Navigate', label: 'Overview', description: 'Folders, review queue summary, tasks and health', href: '/', keywords: ['home', 'dashboard'] },
  { id: 'nav-files', group: 'Navigate', label: 'Files', description: 'Browse and filter every indexed file', href: '/files', keywords: ['browser', 'library'] },
  { id: 'nav-assets', group: 'Navigate', label: 'Assets', description: 'Project assets list', href: '/assets', keywords: ['catalog'] },
  { id: 'nav-matrix', group: 'Navigate', label: 'Asset Matrix', description: 'Pipeline step matrix across project assets', href: '/assets?view=matrix', keywords: ['pipeline', 'grid', 'steps'] },
  { id: 'nav-versions', group: 'Navigate', label: 'Versions', description: 'All asset versions and review status', href: '/versions', keywords: ['review'] },
  { id: 'nav-review', group: 'Navigate', label: 'Review Queues', description: 'Playlists with 3D camera poses and draw-over notes', href: '/review', keywords: ['playlists', 'dailies'] },
  { id: 'nav-tasks', group: 'Navigate', label: 'Tasks', description: 'All tasks as list or Kanban board', href: '/tasks', keywords: ['board', 'kanban'] },
  { id: 'nav-my-tasks', group: 'Navigate', label: 'My Tasks', description: 'Open, due and blocked tasks assigned to you', href: '/tasks/mine', keywords: ['mine'] },
  { id: 'nav-milestones', group: 'Navigate', label: 'Milestones', description: 'Milestones, progress and timeline view', href: '/milestones', keywords: ['schedule', 'timeline'] },
  { id: 'nav-audits', group: 'Navigate', label: 'Audits', description: 'Naming, portability, duplicates and budget audits', href: '/audits', keywords: ['budgets', 'health'] },
  { id: 'nav-readiness', group: 'Navigate', label: 'Readiness', description: 'Level approval progress and transitive budgets', href: '/readiness', keywords: ['levels', 'budgets'] },
  { id: 'nav-history', group: 'Navigate', label: 'Recent Changes', description: 'Activity and file event history', href: '/history', keywords: ['events', 'log'] },
  { id: 'nav-sources', group: 'Navigate', label: 'Sources', description: 'Indexed folders on this machine', href: '/sources', keywords: ['folders'] },
  { id: 'nav-settings', group: 'Navigate', label: 'Settings', description: 'Appearance, budgets, naming and task trackers', href: '/settings', keywords: ['prefs', 'config'] },
]

export async function searchProjectPalette(
  payload: Payload,
  projectId: number | string,
  rawQuery: string,
): Promise<PaletteHit[]> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) return []

  const q = rawQuery.trim().slice(0, 100)
  const refMatch = /^(?:ggt-)?(\d+)$/i.exec(q)
  const refNum = refMatch ? Number(refMatch[1]) : null

  const taskWhere = q
    ? refNum && Number.isSafeInteger(refNum)
      ? {
          and: [
            { project: { equals: pid } },
            { or: [{ title: { contains: q } }, { ref: { equals: refNum } }] },
          ],
        }
      : { and: [{ project: { equals: pid } }, { title: { contains: q } }] }
    : { project: { equals: pid } }

  const [assetsRes, tasksRes, playlistsRes, milestonesRes, versionsWhere] = await Promise.all([
    payload.find({
      collection: 'assets',
      where: q ? { and: [{ project: { equals: pid } }, { name: { contains: q } }] } : { project: { equals: pid } },
      sort: '-updatedAt',
      limit: q ? 8 : 4,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'tasks',
      where: taskWhere as never,
      sort: '-updatedAt',
      limit: q ? 8 : 4,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'playlists',
      where: q ? { and: [{ project: { equals: pid } }, { name: { contains: q } }] } : { project: { equals: pid } },
      sort: '-updatedAt',
      limit: q ? 6 : 3,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      collection: 'milestones',
      where: q ? { and: [{ project: { equals: pid } }, { title: { contains: q } }] } : { project: { equals: pid } },
      sort: '-updatedAt',
      limit: q ? 6 : 3,
      pagination: false,
      depth: 0,
    }),
    buildVersionsWhere(payload, { projectId: pid, q: q || undefined }),
  ])

  const versionsRes =
    versionsWhere.empty || !versionsWhere.where
      ? { docs: [] }
      : await payload.find({
          collection: 'versions',
          where: versionsWhere.where,
          sort: '-id',
          limit: q ? 8 : 4,
          pagination: false,
          depth: 1,
        })

  const hits: PaletteHit[] = []

  for (const doc of assetsRes.docs as unknown as Record<string, unknown>[]) {
    hits.push({
      id: `asset-${doc.id}`,
      group: 'Assets',
      label: String(doc.name ?? 'Asset'),
      description: `${String(doc.assetType ?? 'other')} · ${String(doc.status ?? 'todo')}`,
      href: `/assets/${doc.id}`,
      keywords: [String(doc.assetType ?? ''), String(doc.status ?? '')].filter(Boolean),
    })
  }

  for (const doc of versionsRes.docs as unknown as Record<string, unknown>[]) {
    const asset = doc.asset && typeof doc.asset === 'object' ? (doc.asset as Record<string, unknown>) : null
    const assetName = String(asset?.name ?? 'Asset')
    const num = Number(doc.number ?? 1)
    hits.push({
      id: `version-${doc.id}`,
      group: 'Versions',
      label: `${assetName} v${num}`,
      description: `${doc.step ? `${String(doc.step)} · ` : ''}${String(doc.reviewStatus ?? 'pending')}`,
      href: `/versions/${doc.id}`,
      keywords: [assetName, `v${num}`, String(doc.step ?? ''), String(doc.reviewStatus ?? '')].filter(Boolean),
    })
  }

  for (const doc of tasksRes.docs as unknown as Record<string, unknown>[]) {
    const refTag = doc.ref != null ? `GGT-${doc.ref}` : ''
    hits.push({
      id: `task-${doc.id}`,
      group: 'Tasks',
      label: refTag ? `${refTag} · ${String(doc.title ?? 'Task')}` : String(doc.title ?? 'Task'),
      description: `${doc.step ? `${String(doc.step)} · ` : ''}${String(doc.status ?? 'todo')}`,
      href: `/tasks/${doc.id}`,
      keywords: [refTag, String(doc.status ?? ''), String(doc.step ?? '')].filter(Boolean),
    })
  }

  for (const doc of playlistsRes.docs as unknown as Record<string, unknown>[]) {
    hits.push({
      id: `playlist-${doc.id}`,
      group: 'Review queues',
      label: String(doc.name ?? 'Review queue'),
      description: doc.kind === 'dynamic' ? 'Dynamic filter queue' : 'Manual playlist',
      href: `/review/${doc.id}`,
      keywords: ['review', 'queue', String(doc.kind ?? '')],
    })
  }

  for (const doc of milestonesRes.docs as unknown as Record<string, unknown>[]) {
    hits.push({
      id: `milestone-${doc.id}`,
      group: 'Milestones',
      label: String(doc.title ?? 'Milestone'),
      description: doc.dueOn ? `Due ${String(doc.dueOn)}` : String(doc.state ?? 'open'),
      href: `/milestones/${doc.id}`,
      keywords: [String(doc.state ?? ''), String(doc.dueOn ?? '')].filter(Boolean),
    })
  }

  return hits
}
