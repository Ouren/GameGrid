import { Skeleton, Stack } from '@mantine/core'
import Link from 'next/link'
import React, { Suspense } from 'react'

import { AutoGroupButton } from '@/components/app/AutoGroupModal'
import { FileBrowser } from '@/components/app/FileBrowser'
import { PageHeader } from '@/components/app/PageHeader'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Files' }

function FilesSkeleton() {
  return (
    <Stack gap="xs" aria-busy="true" data-testid="files-skeleton">
      <Skeleton height={36} />
      <Skeleton height={36} />
      <Skeleton height={36} />
    </Stack>
  )
}

export default function FilesPage() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - var(--gg-chrome, 32px) - var(--gg-drawer-row, 0px))', minHeight: 420 }}>
      <PageHeader icon="files" title="Files" hint="Search and filter what is in your folders. Tick files to make an asset or a new version from them; tick exactly two to compare them.">
        <AutoGroupButton />
        <Link className="gg-link" href="/graph" prefetch={false} data-testid="files-graph-link">
          Dependency graph
        </Link>
      </PageHeader>
      <Suspense fallback={<FilesSkeleton />}>
        <FileBrowser />
      </Suspense>
    </div>
  )
}
