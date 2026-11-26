import React, { Suspense } from 'react'

import { FileBrowser } from '@/components/app/FileBrowser'
import { PageHeader } from '@/components/app/PageHeader'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Files' }

export default function FilesPage() {
  return (
    <>
      <PageHeader icon="files" title="Files" hint="Search and filter what is in your folders. Tick files to make an asset or a new version from them; tick exactly two to compare them." />
      <Suspense fallback={null}>
        <FileBrowser />
      </Suspense>
    </>
  )
}
