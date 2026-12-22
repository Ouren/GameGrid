/**
 * Actionable Overview data loader: unapproved versions needing review and recent Review Queues
 * for the active project. Dynamically imported by `/` only when SQL probes indicate rows exist.
 */
import type { Payload } from 'payload'

export interface OverviewReviewItem {
  id: number
  number: number
  assetName: string
  assetType: string
  reviewStatus: 'pending' | 'needs-changes' | 'approved'
  step: string | null
}

export interface OverviewPlaylistItem {
  id: number
  name: string
  kind: 'manual' | 'dynamic'
  count: number | null
}

export interface OverviewActionData {
  needsReview: OverviewReviewItem[]
  playlists: OverviewPlaylistItem[]
}

export async function loadOverviewActions(
  payload: Payload,
  projectId: number | string,
  opts?: { hasVersions?: boolean; hasPlaylists?: boolean },
): Promise<OverviewActionData> {
  const pid = Number(projectId)
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { needsReview: [], playlists: [] }
  }

  const [versionsRes, playlistsRes] = await Promise.all([
    opts?.hasVersions === false
      ? Promise.resolve({ docs: [] })
      : payload.find({
          collection: 'versions',
          where: {
            and: [
              { 'asset.project': { equals: pid } },
              { reviewStatus: { in: ['pending', 'needs-changes'] } },
            ],
          },
          sort: '-id',
          limit: 6,
          pagination: false,
          depth: 0,
          select: { asset: true, number: true, reviewStatus: true, step: true },
        }),
    opts?.hasPlaylists === false
      ? Promise.resolve({ docs: [] })
      : payload.find({
          collection: 'playlists',
          where: { project: { equals: pid } },
          sort: '-updatedAt',
          limit: 5,
          pagination: false,
          depth: 0,
        }),
  ])

  const assetIds = [
    ...new Set(
      (versionsRes.docs as unknown as Record<string, unknown>[])
        .map((v) => (typeof v.asset === 'object' && v.asset !== null ? (v.asset as { id?: unknown }).id : v.asset))
        .filter((id) => id !== null && id !== undefined)
        .map(Number)
        .filter(Number.isSafeInteger),
    ),
  ]
  const assetById = new Map<number, { name?: unknown; assetType?: unknown }>()
  if (assetIds.length > 0) {
    const aRes = await payload.find({
      collection: 'assets',
      where: { id: { in: assetIds } },
      limit: assetIds.length,
      pagination: false,
      depth: 0,
      select: { name: true, assetType: true },
    })
    for (const a of aRes.docs as unknown as Record<string, unknown>[]) {
      assetById.set(Number(a.id), { name: a.name, assetType: a.assetType })
    }
  }

  const needsReview: OverviewReviewItem[] = (versionsRes.docs as unknown as Record<string, unknown>[]).map((v) => {
    const aid = Number(typeof v.asset === 'object' && v.asset !== null ? (v.asset as { id?: unknown }).id : v.asset)
    const asset = assetById.get(aid) ?? null
    const rawReview = String(v.reviewStatus ?? 'pending')
    const reviewStatus =
      rawReview === 'needs-changes' || rawReview === 'approved' ? rawReview : 'pending'
    return {
      id: Number(v.id),
      number: Number(v.number ?? 1),
      assetName: String(asset?.name ?? 'Untitled asset'),
      assetType: String(asset?.assetType ?? 'other'),
      reviewStatus,
      step: typeof v.step === 'string' && v.step.trim() ? v.step.trim() : null,
    }
  })

  const playlists: OverviewPlaylistItem[] = (playlistsRes.docs as unknown as Record<string, unknown>[]).map((p) => {
    const kind = p.kind === 'dynamic' ? 'dynamic' : 'manual'
    const ids = Array.isArray(p.versionIds) ? p.versionIds : []
    return {
      id: Number(p.id),
      name: String(p.name ?? 'Untitled queue'),
      kind,
      count: kind === 'manual' ? ids.length : null,
    }
  })

  return { needsReview, playlists }
}
