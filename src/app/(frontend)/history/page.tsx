import { getPayload } from 'payload'
import React, { Suspense } from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { RecentChanges } from '@/components/app/RecentChanges'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Recent changes' }

export default async function HistoryPage() {
  const payload = await getPayload({ config: await config })
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0, sort: 'name' })
  return (
    <>
      <PageHeader icon="history" title="Recent changes" hint="Files GameGrid has seen added, changed, moved, removed or restored in your folders, newest first." />
      <Suspense>
        <RecentChanges sources={sources.docs.map((s) => ({ id: String(s.id), name: String(s.name) }))} />
      </Suspense>
    </>
  )
}
