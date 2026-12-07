import { notFound } from 'next/navigation'
import React from 'react'

import { ReviewQueuePlayer } from '@/components/app/ReviewQueuePlayer'
import { loadReviewItemAction } from '@/components/app/reviewQueueActions'
import { getAppPayload } from '@/lib/getAppPayload'
import { getPlaylist, resolvePlaylistVersions } from '@/model/playlists'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Review Queue' }

export default async function ReviewQueuePlayerPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getAppPayload()
  const playlist = await getPlaylist(payload, id)
  if (!playlist) notFound()

  const versionIds = await resolvePlaylistVersions(payload, playlist)
  const firstRes = versionIds.length > 0 ? await loadReviewItemAction(versionIds[0]!) : null
  const initialItem = firstRes && firstRes.ok ? firstRes.item : null

  return <ReviewQueuePlayer playlist={playlist} versionIds={versionIds} initialItem={initialItem} />
}
