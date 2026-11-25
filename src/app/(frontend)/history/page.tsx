import { Title } from '@mantine/core'
import { getPayload } from 'payload'
import React, { Suspense } from 'react'

import { RecentChanges } from '@/components/app/RecentChanges'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Recent changes' }

export default async function HistoryPage() {
  const payload = await getPayload({ config: await config })
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0, sort: 'name' })
  return (
    <>
      <Title order={1} mb="md">
        Recent changes
      </Title>
      <Suspense>
        <RecentChanges sources={sources.docs.map((s) => ({ id: String(s.id), name: String(s.name) }))} />
      </Suspense>
    </>
  )
}
