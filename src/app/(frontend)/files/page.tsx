import { Title } from '@mantine/core'
import React, { Suspense } from 'react'

import { FileBrowser } from '@/components/app/FileBrowser'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Files' }

export default function FilesPage() {
  return (
    <>
      <Title order={1} mb="md">
        Files
      </Title>
      <Suspense fallback={null}>
        <FileBrowser />
      </Suspense>
    </>
  )
}
