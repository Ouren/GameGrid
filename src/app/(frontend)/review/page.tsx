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
      depth: 1,
    }),
  ])

  const counts = await Promise.all(playlists.map((pl) => resolvePlaylistVersions(payload, pl)))
  const queues: PlaylistSummaryRow[] = playlists.map((playlist, i) => ({
    playlist,
    resolvedCount: counts[i]?.length ?? 0,
  }))

  const recentVersions: VersionPickOption[] = recentRes.docs.map((v) => ({
    id: Number(v.id),
    label: `${typeof v.asset === 'object' && v.asset ? v.asset.name : 'Asset'} v${v.number ?? '?'}`,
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
