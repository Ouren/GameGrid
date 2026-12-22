import React from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { ReviewQueueList, type PlaylistSummaryRow, type VersionPickOption } from '@/components/app/ReviewQueueList'
import { getRequestProject } from '@/runtime/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { listProjectPlaylists, resolvePlaylistVersions } from '@/model/playlists'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Review Queues' }

export default async function ReviewQueuesPage() {
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)

  const [playlists, recentRes] = await Promise.all([
    listProjectPlaylists(payload, project.id),
    payload.find({
      collection: 'versions',
      where: { 'asset.project': { equals: project.id } },
      sort: '-id',
      limit: 60,
      pagination: false,
      depth: 0,
      select: { asset: true, number: true, reviewStatus: true },
    }),
  ])

  const assetIds = [
    ...new Set(
      recentRes.docs
        .map((v) => (typeof v.asset === 'object' && v.asset !== null ? v.asset.id : v.asset))
        .filter((id) => id !== null && id !== undefined)
        .map(Number)
        .filter(Number.isSafeInteger),
    ),
  ]
  const assetNames = new Map<number, string>()
  if (assetIds.length > 0) {
    const assetsRes = await payload.find({
      collection: 'assets',
      where: { id: { in: assetIds } },
      limit: assetIds.length,
      pagination: false,
      depth: 0,
      select: { name: true },
    })
    for (const a of assetsRes.docs) assetNames.set(Number(a.id), String(a.name ?? 'Asset'))
  }

  const counts = await Promise.all(playlists.map((pl) => resolvePlaylistVersions(payload, pl)))
  const queues: PlaylistSummaryRow[] = playlists.map((playlist, i) => ({
    playlist,
    resolvedCount: counts[i]?.length ?? 0,
  }))

  const recentVersions: VersionPickOption[] = recentRes.docs.map((v) => ({
    id: Number(v.id),
    label: `${assetNames.get(Number(typeof v.asset === 'object' && v.asset ? v.asset.id : v.asset)) ?? 'Asset'} v${v.number ?? '?'}`,
    reviewStatus: String(v.reviewStatus ?? 'pending'),
  }))

  return (
    <>
      <PageHeader
        icon="version"
        title="Review Queues"
        hint={<>Dailies playlists and spatial review screening for {project.name}.</>}
      />
      <ReviewQueueList queues={queues} recentVersions={recentVersions} />
    </>
  )
}
