/**
 * Project-scoped search index queries for the Ctrl+K Command Palette (`@mantine/spotlight`).
 */
import type { Payload } from 'payload'

import { buildVersionsWhere } from './versionQuery'

export type PaletteGroup = 'Recent' | 'Files' | 'Assets' | 'Versions' | 'Tasks' | 'Review queues' | 'Milestones' | 'Commands' | 'Navigate'

/** Order the palette shows its groups in. */
export const PALETTE_GROUP_ORDER: readonly PaletteGroup[] = ['Recent', 'Files', 'Assets', 'Versions', 'Tasks', 'Review queues', 'Milestones', 'Commands', 'Navigate']

/** Longest query the palette sends or searches; longer input is cut. */
export const PALETTE_QUERY_MAX = 100

/** Most file hits one palette search returns. */
export const PALETTE_FILE_HITS_MAX = 8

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

/** One indexed file as a palette entry. */
export function fileRowToPaletteHit(row: { id: number | string; name: string; relPath: string; assetType?: string }): PaletteHit {
  const slash = row.relPath.lastIndexOf('/')
  const folder = slash < 0 ? '' : row.relPath.slice(0, slash)
  return {
    id: `file-${row.id}`,
    group: 'Files',
    label: row.name,
    description: [folder, row.assetType].filter(Boolean).join(' · ') || undefined,
    href: `/files/${row.id}`,
  }
}

export async function searchProjectPalette(
  payload: Payload,
  projectId: number | string,
  rawQuery: string,
): Promise<PaletteHit[]> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) return []

  const q = String(rawQuery ?? '').trim().slice(0, PALETTE_QUERY_MAX)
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
          depth: 0,
          select: { asset: true, number: true, step: true, reviewStatus: true },
        })
  const verAssetIds = [
    ...new Set(
      (versionsRes.docs as unknown as Record<string, unknown>[])
        .map((v) => (typeof v.asset === 'object' && v.asset !== null ? (v.asset as { id?: unknown }).id : v.asset))
        .filter((id) => id !== null && id !== undefined)
        .map(Number)
        .filter(Number.isSafeInteger),
    ),
  ]
  const verAssetNames = new Map<number, string>()
  if (verAssetIds.length > 0) {
    const vaRes = await payload.find({
      collection: 'assets',
      where: { id: { in: verAssetIds } },
      limit: verAssetIds.length,
      pagination: false,
      depth: 0,
      select: { name: true },
    })
    for (const a of vaRes.docs as unknown as Record<string, unknown>[]) {
      verAssetNames.set(Number(a.id), String(a.name ?? 'Asset'))
    }
  }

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
    const aid = Number(typeof doc.asset === 'object' && doc.asset !== null ? (doc.asset as { id?: unknown }).id : doc.asset)
    const assetName = verAssetNames.get(aid) ?? 'Asset'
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
